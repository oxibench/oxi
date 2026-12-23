// The page inside the desktop app (site/desktop/, docs/desktop.md), against the app's real bridge without its window
// (`oxi-desktop --serve`), and proof that the website carries none of it.
//   - website: no OXI_NATIVE, no Batch, no request for site/desktop/ or the bridge
//   - save: a new document asks where, then ⌘S writes back; changed on disk asks; a file from another app is not overwritten
//   - reopen after a restart: the document still belongs to its file
//   - tools run on the native engine (no wasm request); Cancel answers at once
//   - Studio: files, live result, chain, developer panel, reports, recipes; Models opens
//   - Batch: per-file state, a failing file, nothing replaced, cancel, the question on closing, command line and recipe
//   - Watch: a new file is processed, the watch survives a restart, Stop; a watch with a password says it is not kept
//
//   cargo build -p oxi-desktop --no-default-features     (or OXI_DESKTOP_BIN=<binary>; without one the app part is skipped)
//   PORT=8133 node site/scripts/qa-all.mjs --only desktop-page
//   BASE=http://localhost:8191/ node site/scripts/dev/desktop-page.mjs
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './shell-cdp.mjs';

const BASE = process.env.BASE || `http://localhost:${process.env.PORT || 8133}/`;
const site = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const built = process.env.OXI_DESKTOP_BIN || path.join(site, '../target/debug/oxi-desktop');
let pass = 0, fail = 0;
const check = (ok, name, info = '') => { if (ok) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name}${info !== '' ? `  (${String(info).slice(0, 300)})` : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const t = Date.now(); for (;;) { const v = await Promise.resolve().then(fn).catch(() => null); if (v) return v; if (Date.now() - t > ms) return null; await sleep(60); } };
const section = async (name, fn) => { try { await fn(); } catch (e) { check(false, `${name}: script error`, (e && e.stack) || e); } };

const b = await launch();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-desktop-page-'));
const requests = new Map(); // sessionId -> [url]
b.on((m) => { if (m.method === 'Network.requestWillBeSent') { const l = requests.get(m.sessionId); if (l) l.push(m.params.request.url); } });
async function newPage(o) {
  const p = await b.page({ theme: 'light', ...o });
  requests.set(p.sessionId, []);
  p.requests = requests.get(p.sessionId);
  await b.send('Network.enable', {}, p.sessionId);
  const { ev } = p;
  p.ev = (x) => { let t; return Promise.race([ev(x), new Promise((_, no) => { t = setTimeout(() => no(new Error(`no answer from the page: ${x.slice(0, 90)}`)), 30000); })]).finally(() => clearTimeout(t)); };
  p.sel = (s, ms) => until(() => p.ev(`!!document.querySelector(${JSON.stringify(s)})`), ms);
  p.click = async (find) => { // a real press in the middle of the element an expression finds
    const where = () => p.ev(`(() => { const e = ${find}; if (!e) return null; const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    if (!(await p.ev(`(() => { const e = ${find}; if (e) e.scrollIntoView({ block: 'center', behavior: 'instant' }); return !!e; })()`))) throw new Error(`nothing to press: ${find}`);
    let at = await where();
    for (let i = 0; i < 40; i++) { await sleep(60); const now = await where(); if (now.join() === at.join()) break; at = now; } // results scroll into view
    for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount: 1 }, p.sessionId);
  };
  p.button = (text, root = 'document') => `[...${root}.querySelectorAll('button')].find((x) => x.offsetParent && ${text}.test(x.textContent.trim()))`;
  p.save = () => p.key('s', { meta: true, code: 83, codeName: 'KeyS' });
  p.toast = (re, ms = 8000) => until(() => p.ev(`[...document.querySelectorAll('.sx-toast')].map((t) => t.textContent).filter((t) => ${re}.test(t)).pop() || ''`), ms);
  return p;
}

/* ------------------------------------------------------------------ the website */
await section('website', async () => {
  const p = await newPage();
  await p.go(`${BASE}?mode=simple#/`, 1200);
  check(await p.ev(`typeof window.OXI_NATIVE === 'undefined' && !document.documentElement.classList.contains('is-native')`), 'website: OXI_NATIVE does not exist');
  check(await p.ev(`![...document.querySelectorAll('#sx-nav a')].some((a) => /Batch/.test(a.textContent))`), 'website: no Batch in the sidebar');
  await p.ev(`location.hash = '#/batch'; 1`);
  await sleep(500);
  check(await p.ev(`!document.querySelector('.wk')`), 'website: #/batch opens no station');
  await p.ev(`location.hash = '#/t/pdf-compress'; 1`);
  await sleep(700);
  await p.ev(`location.hash = '#/t/doc-editor'; 1`);
  await p.sel('.ed-fr');
  await sleep(500);
  const bad = p.requests.filter((u) => /\/desktop\/|__native/.test(u));
  check(p.requests.length > 10 && !bad.length, 'website: nothing native is requested', bad.join());
  check(!/['"]desktop\//.test(fs.readFileSync(path.join(site, 'coi-sw.js'), 'utf8')) && /!f\.startsWith\('desktop\/'\)/.test(fs.readFileSync(path.join(site, 'scripts/stage-engine.mjs'), 'utf8')), 'website: the offline worker does not store it');
  const text = await p.ev(`document.querySelector('#app').textContent`);
  check(!/oxi-ui|Studio/.test(text) && /no published download/.test(text), 'website: the Desktop app text describes this app', text.slice(0, 200));
});

/* ------------------------------------------------------------------ the app */
if (!fs.existsSync(built)) {
  console.log(`SKIP the app: ${built} is not built (cargo build -p oxi-desktop --no-default-features)`);
} else {
  const bin = path.join(tmp, 'oxi-desktop');
  fs.copyFileSync(built, bin); // a build may replace the original while this runs
  const files = path.join(tmp, 'files'), saved = path.join(files, 'saved');
  for (const d of ['saved', 'in', 'out']) fs.mkdirSync(path.join(files, d), { recursive: true });
  const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const n = s.address().port; s.close(() => r(n)); }); });
  let server = null, log = '';
  process.once('exit', () => { try { server.kill('SIGKILL'); } catch { /* gone */ } fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); });
  const startApp = async () => {
    log = '';
    server = spawn(bin, ['--serve', String(port), '--root', site, '--files', files, '--data', path.join(tmp, 'data')], { stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [server.stdout, server.stderr]) s.on('data', (d) => { log += d; });
    const m = await until(() => /http:\/\/\S+token=\S+/.exec(log), 20000);
    if (!m) throw new Error(`the app did not start: ${log}`);
    return m[0];
  };
  const stopApp = () => new Promise((r) => { server.once('exit', r); server.kill(); });
  const home = `http://127.0.0.1:${port}/`;
  const enter = async (p, hash = '#/') => {
    await p.go(`${home}?mode=simple${hash}`, 300);
    if (!(await until(() => p.ev(`!!(window.OXI_SHELL && window.OXI_NATIVE && window.OXI_NATIVE.batch)`), 20000))) throw new Error('the page did not start in the app');
  };
  /** Files of --files by name, as grants, in window.G; the folder dialog then answers with the named folder. */
  const grants = (p) => p.ev(`(async () => { const N = OXI_NATIVE; if (!window.__pick) window.__pick = N.pick; const [root] = await window.__pick({ folder: true }); window.G = Object.fromEntries((await N.call('file.list', { id: root.id })).map((g) => [g.name, g])); window.FOLDER = 'out'; N.pick = (o) => (o.folder ? Promise.resolve([window.G[window.FOLDER]]) : window.__pick(o)); return Object.keys(window.G).join(); })()`);
  const status = (p) => p.ev(`document.querySelector('.ed-fr-status').dataset.state`);
  const list = (d) => fs.readdirSync(path.join(files, d)).sort();
  const typeInTitle = async (p, t) => { await p.click(`document.querySelector('.ed-doc-content h1')`); await sleep(80); await p.type(t); await sleep(250); };
  let p;

  await section('save', async () => {
    p = await newPage();
    await p.go(await startApp(), 600);
    await enter(p, '#/t/doc-editor');
    check(!p.requests.some((u) => /coi-sw|offline\.js\?/.test(u)) && await p.ev(`document.querySelector('.footer__links a[href="#app"]').offsetParent === null`), 'app: no service worker, no "Desktop app" link');
    check(await until(() => p.ev(`!!${p.button('/sample/i')}`), 20000), 'app: the document editor opens');
    await p.click(p.button('/sample/i'));
    await until(async () => (await status(p)) === 'saved', 30000);
    await sleep(600);
    await typeInTitle(p, 'One');
    check(await until(() => /Dirty\(true\)/.test(log), 4000), 'save: unsaved work is reported to the window');
    await p.save();
    const t = await p.toast('/Saved .* in saved/');
    const name = list('saved')[0];
    check(/\.docx$/.test(name || ''), 'save: ⌘S on a new document opens the Save dialog and writes the file', list('saved').join());
    check(/Show in/.test(t || ''), 'save: the message says where and offers to show it', t);
    const at = path.join(saved, name);
    const size = () => fs.statSync(at).mtimeMs;
    const first = size();
    await sleep(300);
    await typeInTitle(p, 'Two');
    await p.save();
    check(await until(() => size() > first), 'save back: ⌘S writes the same file');
    check(list('saved').length === 1, 'save back: no second file', list('saved').join());
    await until(async () => /Dirty\(false\)\s*$/.test(log.trim()), 4000);
    check(/Dirty\(false\)/.test(log.slice(log.indexOf('Dirty(true)'))), 'save back: the window may close without asking');

    // another app changes it
    fs.appendFileSync(at, ' ');
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(at, later, later);
    const changed = fs.readFileSync(at);
    await typeInTitle(p, 'Three');
    await p.save();
    check(await p.sel('dialog[open]') && /changed this file/.test(await p.ev(`document.querySelector('dialog[open]').textContent`)), 'changed on disk: asks before replacing');
    check(fs.readFileSync(at).equals(changed), 'changed on disk: the file is untouched while it asks');
    await p.click(p.button('/^Cancel$/', `document.querySelector('dialog[open]')`));
    await sleep(300);
    check(fs.readFileSync(at).equals(changed), 'changed on disk: Cancel keeps the other version');
    await p.save();
    await p.sel('dialog[open]');
    await p.click(p.button('/^Replace$/', `document.querySelector('dialog[open]')`));
    check(await until(() => !fs.readFileSync(at).equals(changed)), 'changed on disk: Replace writes it');

    // restart the app and come back
    await until(async () => (await status(p)) === 'saved');
    await sleep(500);
    await stopApp();
    await p.go('about:blank', 200);
    await p.go(await startApp(), 600);
    await enter(p, '#/t/doc-editor');
    check(await until(() => p.ev(`/Three/.test((document.querySelector('.ed-doc-content h1') || {}).textContent || '')`), 20000), 'restart: the document is back');
    await sleep(600);
    const before = size();
    await typeInTitle(p, 'Four');
    await p.save();
    check(await until(() => size() !== before) && list('saved').length === 1, 'restart: ⌘S still saves to the same file', list('saved').join());

    // the File menu does the same
    const b4 = size();
    await typeInTitle(p, 'Five');
    await p.ev(`window.dispatchEvent(new CustomEvent('oxi:native', { cancelable: true, detail: { type: 'menu', id: 'save' } })); 1`);
    check(await until(() => size() !== b4), 'menu: Save saves');
  });

  await section('files of other apps', async () => {
    fs.writeFileSync(path.join(files, 'note.md'), '# Hello\n\nA *note*.\n');
    // an RTF as another app writes it, and a DOCX for the tools below
    fs.writeFileSync(path.join(files, 'letter.rtf'), '{\\rtf1\\ansi\\ansicpg1252\\cocoartf2822{\\fonttbl\\f0\\fswiss Helvetica;}\\f0\\fs24 Hello from another app\\par}');
    await grants(p);
    const made = await p.ev(`(async () => { const N = OXI_NATIVE; const { client } = await OXI_WASM_BRIDGE.getClient(); const r = await client.run({ format: 'docx' }, [{ name: 'note.md', data: (await N.call('file.read', { id: G['note.md'].id })).bytes }]).result; return btoa(String.fromCharCode(...new Uint8Array(r.outputs[0].data))); })()`);
    fs.writeFileSync(path.join(files, 'other.docx'), Buffer.from(made, 'base64'));
    await enter(p, '#/');
    await grants(p);
    await p.ev(`(async () => { const f = await OXI_NATIVE.fileFrom(G['letter.rtf']); location.hash = '#/t/doc-editor'; await new Promise((r) => setTimeout(r, 1200)); OXI_SHELL.routeFiles([f]); })()`);
    const dlg = await until(() => p.ev(`(() => { const d = document.querySelector('dialog[open]'); return d ? d.textContent : ''; })()`), 1500);
    if (dlg) await p.ev(`(() => { const d = document.querySelector('dialog[open]'); const x = [...d.querySelectorAll('button')].find((e) => /open|replace|continue/i.test(e.textContent)); if (x) x.click(); return 1; })()`);
    check(await until(() => p.ev(`/Hello from/.test((document.querySelector('.ed-doc-content') || {}).textContent || '')`), 15000), 'open: a file from the disk opens in the editor');
    await sleep(600);
    const orig = fs.readFileSync(path.join(files, 'letter.rtf'));
    await p.click(`document.querySelector('.ed-doc-content p')`);
    await sleep(80);
    await p.type('X');
    await sleep(250);
    await p.save();
    const why = await p.toast('/another app/');
    check(Boolean(why), 'lossless rule: saving a file of another app says why it becomes a new file', why);
    check(await until(() => list('saved').some((n) => /^letter/.test(n))), 'lossless rule: and writes a new one', list('saved').join());
    check(fs.readFileSync(path.join(files, 'letter.rtf')).equals(orig), 'lossless rule: the original is untouched');
  });

  await section('engine', async () => {
    await enter(p, '#/t/docx-to-pdf');
    await grants(p);
    p.requests.length = 0;
    await sleep(500);
    await p.ev(`OXI_NATIVE.fileFrom(G['other.docx']).then((f) => OXI_SHELL.routeFiles([f])); 1`);
    await until(() => p.ev(`(() => { const x = document.querySelector('.sx-act'); return !!x && !x.disabled; })()`));
    await p.click(`document.querySelector('.sx-act')`);
    check(await until(() => p.ev(`!!document.querySelector('.sx-res')`), 20000), 'engine: a tool runs in the app');
    check(!p.requests.some((u) => /\.wasm|engine-worker|engine\/js/.test(u)), 'engine: and needs no WebAssembly', p.requests.filter((u) => /wasm|engine/.test(u)).join());
    await p.click(p.button('/^Save…$/', `document.querySelector('.sx-tool')`));
    check(await until(() => list('saved').includes('other.pdf')) && fs.readFileSync(path.join(saved, 'other.pdf')).subarray(0, 5).toString() === '%PDF-', 'engine: Save… writes the result', list('saved').join());

    await b.send('Network.disable', {}, p.sessionId); // else DevTools copies the 24 MB body
    const cancelled = await p.ev(`(async () => {
      const { client } = await OXI_WASM_BRIDGE.getClient();
      const data = new Uint8Array(24e6); for (let i = 0; i < data.length; i += 65536) crypto.getRandomValues(data.subarray(i, i + 65536));
      const h = client.run({ pipeline: { steps: [{ tool: 'archive.create', opts: { format: 'txz', level: 9 } }] } }, [{ name: 'big.bin', data: data.buffer }]);
      await new Promise((r) => setTimeout(r, 400));
      const t = performance.now();
      h.cancel();
      const code = await h.result.then(() => 'finished', (e) => e.code);
      return [code, performance.now() - t];
    })()`);
    check(cancelled[0] === 'E-CANCELLED' && cancelled[1] < 1000, 'engine: Cancel answers at once', cancelled.join());
  });

  const wk = `document.querySelector('.wk')`;
  const set = (sel, value, type = 'input') => p.ev(`(() => { const s = document.querySelector(${JSON.stringify(sel)}); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('${type}', { bubbles: true })); return s.value; })()`);
  const text = (sel) => p.ev(`(document.querySelector(${JSON.stringify(sel)}) || {}).textContent || ''`);
  const menu = (id) => p.ev(`window.dispatchEvent(new CustomEvent('oxi:native', { cancelable: true, detail: { type: 'menu', id: '${id}' } })); 1`);
  const drop = (...names) => p.ev(`window.dispatchEvent(new CustomEvent('oxi:native', { detail: { type: 'drop', files: ${JSON.stringify(names)}.map((n) => G[n]) } })); 1`);
  const tool = (name) => `[...document.querySelectorAll('.wk-tool')].find((x) => x.querySelector('b').textContent === '${name}')`;
  const pill = (name) => p.button(`/^${name}$/`, `document.querySelector('.wk-pills')`);
  const tab = (name) => p.button(`/^${name}$/`, `document.querySelector('.wk-stabs')`);
  const rows = () => p.ev(`[...document.querySelectorAll('.wk-grid tbody tr')].map((l) => [l.querySelector('.wk-c-name span:last-child').textContent, l.dataset.state])`);
  const finished = () => until(() => p.ev(`/(done|failed|cancelled).* in [\\d.]+ s/.test((document.querySelector('.wk[data-station=batch] .wk-result') || {}).textContent || '')`), 60000);

  await section('studio', async () => {
    await enter(p, '');
    check(await p.sel('.wk[data-station=studio] .wk-drop') && await p.ev(`location.hash === '#/studio'`), 'studio: the app opens on it');
    check(await p.ev(`document.querySelectorAll('.wk-tabs button').length === 5 && getComputedStyle(document.querySelector('.sx-side')).display === 'none'`), 'studio: stations in the title bar, no sidebar');
    await grants(p);
    await drop('other.docx', 'note.md');
    check(await until(() => p.ev(`document.querySelectorAll('.wk-file').length === 2 && /page/i.test(document.querySelector('.wk-view img').alt)`), 20000), 'studio: dropped files open, a document shows its pages');
    await p.click(pill('PDF'));
    check(await until(async () => /other\.pdf/.test(await text('.wk-result')) && !(await p.ev(`document.querySelector('.wk-result').classList.contains('is-stale')`)), 20000), 'studio: picking a format shows the result', await text('.wk-act'));
    fs.rmSync(path.join(saved, 'other.pdf'), { force: true });
    await p.save();
    check(await until(() => list('saved').includes('other.pdf')), 'studio: ⌘S saves it', list('saved').join());

    // a chain, its controls and the developer panel
    await p.click(`document.querySelector('.wk-chip.is-to .wk-chip__x')`);
    await until(() => p.ev(`!document.querySelector('.wk-chip.is-to')`));
    const png = await p.ev(`(async () => { const c = document.createElement('canvas'); c.width = 300; c.height = 200; const x = c.getContext('2d'); x.fillStyle = '#c40'; x.fillRect(20, 20, 200, 100); return c.toDataURL('image/png').split(',')[1]; })()`);
    fs.writeFileSync(path.join(files, 'box.png'), Buffer.from(png, 'base64'));
    fs.writeFileSync(path.join(files, 'blob.xyz'), Buffer.from([1, 0, 254, 3, 0, 9, 200, 7, 0, 1]));
    await grants(p);
    await drop('box.png');
    await until(() => p.ev(`/box\\.png/.test(document.querySelector('.wk-bar').textContent)`));
    await p.click(tab('Edit'));
    await p.click(tool('Resize'));
    await set('.wk-opts [name=width]', '120');
    check(await until(() => p.ev(`(() => { const i = document.querySelector('.wk-view img'); return !!i && i.naturalWidth === 120; })()`), 15000), 'studio: a tool runs as its setting changes');
    await p.click(`document.querySelector('.wk-add')`);
    await p.click(tool('Compress'));
    check(await until(() => p.ev(`document.querySelectorAll('.wk-chip').length === 3 && !document.querySelector('.wk-err') && !document.querySelector('.wk-result').classList.contains('is-stale')`), 15000), 'studio: a second step follows the first', await text('.wk-act'));
    await menu('dev');
    check(await until(async () => /^oxi box\.png -f "image\.resize:width=120.* \| image\.compress/.test(await text('.wk-dev__out'))), 'developer panel: the command', await text('.wk-dev__out'));
    const panel = async (name, re) => { await p.click(p.button(`/^${name}$/`, `document.querySelector('.wk-dev')`)); return until(async () => re.test(await text('.wk-dev__out')), 5000); };
    check(await panel('Recipe', /^version: 1\nsteps:\n {2}- tool: image\.resize/), 'developer panel: the recipe', await text('.wk-dev__out'));
    check(await panel('Plan', /image\.compress/), 'developer panel: the planned route', await text('.wk-dev__out'));
    check(await panel('Log', /finished|wrote|box\.png/), 'developer panel: the log', await text('.wk-dev__out'));
    check(await panel('File', /"format": "png"/), 'developer panel: what the engine found', (await text('.wk-dev__out')).slice(0, 100));
    await menu('dev');

    // steps belong to a kind of file; an unknown file still opens
    await drop('blob.xyz');
    check(await until(() => p.ev(`/blob\\.xyz/.test(document.querySelector('.wk-bar').textContent) && document.querySelectorAll('.wk-chip').length === 1`)), 'studio: a file of no known format opens, without the steps of the picture');
    await p.click(tab('Inspect'));
    await p.click(tool('Checksum'));
    check(await until(async () => /Blake3[0-9a-f]{64}/.test(await text('.wk-facts'))), 'studio: a report is shown', await text('.wk-view'));
    await p.click(`[...document.querySelectorAll('.wk-file__b')].find((x) => /box/.test(x.textContent))`);
    check(await until(() => p.ev(`document.querySelectorAll('.wk-chip').length === 3`)), 'studio: going back to the picture brings its steps back');
    await p.click(tab('Combine'));
    await p.click(tool('Make a PDF'));
    check(await until(async () => /box\.pdf/.test(await text('.wk-result')), 15000), 'studio: one picture among other files becomes a PDF', await text('.wk-act'));

    // a recipe of one's own
    await p.click(`document.querySelector('.wk-rec')`);
    await p.click(p.button('/^Save these steps/', `document.querySelector('.wk-menu')`));
    await p.sel('dialog[open] input');
    await set('dialog[open] input', 'Mine');
    await p.click(p.button('/^Save$/', `document.querySelector('dialog[open]')`));
    check(await until(() => p.ev(`JSON.parse(localStorage.getItem('oxi.recipes'))[0].name === 'Mine' && /Mine/.test(document.querySelector('.wk-rec').textContent)`)), 'recipes: steps are kept under a name');
    await p.click(`document.querySelector('.wk-rec')`);
    await p.click(`document.querySelector('.wk-menu .wk-ib')`);
    check(await until(() => p.ev(`localStorage.getItem('oxi.recipes') === '[]'`)), 'recipes: and can be deleted');
    await p.ev(`(() => { const c = OXI_NATIVE.chain; c.st.steps = []; c.st.to = ''; c.st.name = ''; c.changed('steps'); return 1; })()`);
    check(await until(() => p.ev(`document.querySelector('.wk-view img').alt === 'box.png' && !document.querySelector('.wk-modes')`)), 'studio: without steps the original is on screen again');

    // zoom
    const wide = () => p.ev(`Math.round(document.querySelector('.wk-img').getBoundingClientRect().width * devicePixelRatio)`);
    const pct = () => text('.wk-pct');
    const zoom = (name) => p.click(`document.querySelector('[aria-label^="${name}"]')`);
    const rest = () => sleep(700); // it glides to its size
    const full = await wide();
    check(full === 300 && await pct() === '100%', 'zoom: a small picture shows at its own size', `${full} ${await pct()}`);
    await zoom('Zoom out'); await rest();
    check(await wide() === 225 && await pct() === '75%', 'zoom: out makes it smaller', `${await wide()} ${await pct()}`);
    await zoom('Zoom in'); await zoom('Zoom in'); await zoom('Zoom in'); await rest();
    check(await wide() === 600 && await pct() === '200%', 'zoom: in makes it larger', `${await wide()} ${await pct()}`);
    await p.ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', metaKey: true, ctrlKey: !/Mac/.test(navigator.platform), bubbles: true, cancelable: true })); 1`);
    await rest();
    check(await pct() === '100%' && await p.ev(`[...document.querySelectorAll('.wk-bar button')].find((b) => b.textContent === 'Fit').getAttribute('aria-pressed') === 'true'`), 'zoom: ⌘0 fits it to the window again', await pct());
  });

  await section('models', async () => {
    await menu('models');
    check(await until(async () => /Whisper|no AI tools/.test(await text('.wk[data-station=models]'))), 'models: the station opens', await text('.wk'));
  });

  await section('batch', async () => {
    fs.writeFileSync(path.join(files, 'broken.docx'), 'PK\u0003\u0004 not really');
    await enter(p, '#/tools');
    await sleep(700); // the cross-fade between pages takes no clicks
    await p.click(p.button('/^Batch$/', `document.querySelector('.wk-tabs')`));
    check(await p.sel('.wk[data-station=batch] .wk-side select'), 'batch: the page opens from the title bar', await p.ev(`JSON.stringify([location.hash, document.querySelector('.wk') && document.querySelector('.wk').outerHTML.slice(0, 300), !!document.querySelector('dialog[open]')])`));
    await grants(p);
    await drop('note.md', 'other.docx', 'broken.docx');
    check((await until(async () => { const r = await rows(); return r.length === 3 && r; }))?.length === 3, 'batch: dropped files are listed');
    await until(() => p.ev(`!!${pill('PDF')}`));
    await p.click(pill('PDF'));
    await p.click(`document.querySelector('.wk-act .wk-folder button')`);
    await sleep(200);
    await p.click(`document.querySelector('.wk-go')`);
    check(await finished(), 'batch: it finishes', await text('.wk-act'));
    const r = await rows();
    check(r.map((x) => x[1]).join() === 'done,done,failed', 'batch: each file has its own state', JSON.stringify(r));
    check(await text('.wk-c-out .is-err'), 'batch: a failed file says why');
    check(list('out').join() === 'note.pdf,other.pdf', 'batch: results are in the output folder', list('out').join());
    await p.click(`document.querySelector('.wk-go')`);
    await until(() => list('out').length === 4);
    await finished();
    check(list('out').join() === 'note-2.pdf,note.pdf,other-2.pdf,other.pdf', 'batch: a second run replaces nothing', list('out').join());

    // a chain with a tool, its options, and the text for the command line
    await set('.wk-side select', 'pdf', 'change');
    await p.click(tab('Edit'));
    await p.click(tool('Rotate pages'));
    await p.ev(`(() => { const s = OXI_NATIVE.chain.st; s.steps[0].values.angle = '180'; s.to = 'pdf'; OXI_NATIVE.chain.changed('steps'); return 1; })()`);
    await menu('dev');
    await p.click(p.button('/^Command$/', `document.querySelector('.wk-dev')`));
    check(await until(async () => (await text('.wk-dev__out')) === 'oxi note.md -f "pdf.rotate:angle=180" note.pdf', 4000), 'batch: the command line', await text('.wk-dev__out'));
    await p.click(p.button('/^Recipe$/', `document.querySelector('.wk-dev')`));
    check(await until(async () => (await text('.wk-dev__out')) === 'version: 1\nsteps:\n  - tool: pdf.rotate\n    opts:\n      angle: 180\noutput: pdf\n', 4000), 'batch: the recipe', await text('.wk-dev__out'));
    await menu('dev');

    // cancel, and the question on closing
    for (let i = 0; i < 40; i++) fs.writeFileSync(path.join(files, 'in', `n${String(i).padStart(2, '0')}.md`), `# ${i}\n\n${'Some words on a page. '.repeat(4000)}\n`);
    await p.ev(`(async () => { OXI_NATIVE.batch.takeFolder(G.in); })()`);
    check(await until(async () => (await rows()).length === 40), 'batch: a folder lists its files');
    await p.click(`document.querySelector('.wk-chip:not(.is-src):not(.is-to) .wk-chip__x')`);
    await p.click(`document.querySelector('.wk-go')`);
    await sleep(150);
    await p.ev(`window.dispatchEvent(new CustomEvent('oxi:native', { detail: { type: 'closing' } })); 1`);
    check(await p.sel('dialog.nb-ask[open]', 3000), 'batch: closing the app while it runs asks first');
    await p.click(p.button('/^Keep running$/', `document.querySelector('dialog.nb-ask')`));
    await sleep(100);
    check(!/Close/.test(log), 'batch: Keep running keeps the app open');
    await p.click(p.button('/^Cancel$/', `document.querySelector('.wk-act')`));
    check(await finished(), 'batch: Cancel stops it');
    const s = (await rows()).map((x) => x[1]);
    check(s.includes('cancelled'), 'batch: the rest is marked as cancelled', s.join());
  });

  const watches = () => p.ev(`document.querySelectorAll('.wk-watch').length`);
  await section('watch', async () => {
    for (const f of list('in')) fs.rmSync(path.join(files, 'in', f));
    await menu('watch');
    await p.sel('.wk-set');
    await p.ev(`window.FOLDER = 'in'; 1`);
    await p.click(`document.querySelectorAll('.wk-set button')[0]`);
    await sleep(150);
    await p.ev(`window.FOLDER = 'out'; 1`);
    await p.click(`document.querySelectorAll('.wk-set button')[1]`);
    await sleep(150);
    await p.click(`document.querySelector('.wk-go')`);
    check(await until(async () => (await watches()) === 1), 'watch: it is listed', await text('.wk-act'));
    fs.writeFileSync(path.join(files, 'in', 'late.md'), '# Late\n');
    check(await until(() => list('out').includes('late.pdf'), 20000), 'watch: a new file is processed', list('out').join());
    check(await until(async () => /late\.md · done/.test(await text('.wk-watch'))), 'watch: the list says so', await text('.wk-watch'));
    await stopApp();
    await p.go('about:blank', 200);
    await p.go(await startApp(), 600);
    await enter(p, '#/watch');
    check(await until(async () => (await watches()) === 1), 'watch: it goes on after a restart');
    fs.writeFileSync(path.join(files, 'in', 'later.md'), '# Later\n');
    check(await until(() => list('out').includes('later.pdf'), 20000), 'watch: and still works', list('out').join());
    await p.click(p.button('/^Stop$/', wk));
    check(await until(async () => (await watches()) === 0), 'watch: Stop ends it');

    await grants(p);
    const kept = await p.ev(`OXI_NATIVE.call('watch.start', { folder: G.in.id, out: G.out.id, job: { password: 'x', pipeline: { steps: [{ tool: 'crypto.encrypt' }] } } }).then((w) => w.kept)`);
    await menu('batch');
    await menu('watch');
    if (kept === false) check(await until(async () => /ends when you quit/.test(await text('.wk-watch'))), 'watch: with a password it says it ends when you quit');
    else console.log('SKIP the password line: this build keeps such watches');
    if (await until(() => p.ev(`!!${p.button('/^Stop$/', wk)}`), 3000)) await p.click(p.button('/^Stop$/', wk));

    const errs = p.errors.filter((e) => !/409|Failed to load resource|ERR_|favicon/.test(e));
    check(!errs.length, 'app: no console errors', errs.slice(0, 3).join(' | '));
  });
  if (server) server.kill();
}
b.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
