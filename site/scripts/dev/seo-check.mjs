// The website's pages as a search engine and a visitor without scripts see them, and as the app they open.
// Stages the site like a deploy (twice: once with another address in SITE), serves it like Cloudflare, and checks:
//   every tool, category and conversion in the catalog has its page; status, title, description, canonical, one h1,
//   heading order, structured data, picture texts, links; the sitemap names exactly the indexable pages; every page
//   can be reached from the home page by plain links; no file keeps the old address; the 404 page.
// Then in a browser: every tool page opens its tool and has the options its text names, a sample of tools does real
// work, every conversion page converts a real file, addresses, Back, reload, old links and offline use, and pages
// without JavaScript.
//   node site/scripts/dev/seo-check.mjs [--part text,open,work,convert,app,offline,nojs]     (SHOTS=<dir> saves pictures)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCatalog, loadText, SITE } from '../pages.mjs';
import { makeFixtures } from './convert-matrix-fixtures.mjs';
import { repoDir, siteDir, startServer } from './perf-lib.mjs';
import { launch } from './shell-cdp.mjs';

const pi = process.argv.indexOf('--part');
const part = (n) => pi < 0 || process.argv[pi + 1].split(',').includes(n);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-seo-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
setTimeout(() => { console.log('FAIL timed out'); process.exit(1); }, 9 * 60000).unref();
let pass = 0, fails = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++; else fails++;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond || extra === undefined ? '' : ` ${JSON.stringify(extra).slice(0, 1500)}`}`);
};
/** One line for many pages: fails with the list of those that are wrong. */
const all = (name, list, bad) => { const wrong = list.map((x) => { const r = bad(x); return r ? [x.path ?? x, r === true ? '' : r].join(' ') : null; }).filter(Boolean); ok(`${name} (${list.length})`, wrong.length === 0, wrong); };

const stage = (dir, site) => {
  const r = spawnSync('sh', [path.join(repoDir, 'server/deploy.sh'), '--stage'], { encoding: 'utf8', env: { ...process.env, STAGE_DIR: dir, SITE: site } });
  if (r.status !== 0) { console.log(`FAIL staging: ${r.stderr || r.stdout}`); process.exit(1); }
  return dir;
};
const site = stage(path.join(tmp, 'site'), SITE);
const moved = stage(path.join(tmp, 'moved'), 'https://example.com');
const cat = loadCatalog(siteDir);
const srv = await startServer(site, { port: Number(process.env.SEO_PORT || 0) });
const base = srv.url;

/* ------------------------------------------------------------------ every page as text */
const un = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const get = async (p) => {
  const res = await fetch(new URL(p, base), { redirect: 'manual' });
  const html = await res.text();
  const live = html.replace(/<template[\s\S]*?<\/template>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const attr = (re) => { const m = [...html.matchAll(re)]; return m.length === 1 ? un(m[0][1]) : m.length ? `${m.length} of them` : ''; };
  return {
    path: p, status: res.status, type: res.headers.get('content-type'), html, live,
    title: attr(/<title>([^<]*)<\/title>/g), desc: attr(/<meta name="description" content="([^"]*)">/g), canonical: attr(/<link rel="canonical" href="([^"]*)">/g),
    og: Object.fromEntries([...html.matchAll(/<meta (?:property|name)="((?:og|twitter):[^"]+)" content="([^"]*)">/g)].map((m) => [m[1], un(m[2])])),
    noindex: /<meta name="robots" content="[^"]*noindex/.test(html),
    links: [...live.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map((m) => un(m[1])),
  };
};
const listed = [...fs.readFileSync(path.join(site, 'sitemap.xml'), 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const files = fs.readdirSync(site).filter((f) => f.endsWith('.html'));
const pages = [];
for (let i = 0; i < files.length; i += 16) pages.push(...await Promise.all(files.slice(i, i + 16).map((f) => get(f === 'index.html' ? '/' : `/${f.replace('.html', '')}`))));
const index = pages.filter((p) => p.path !== '/404' && !p.noindex);
const byPath = new Map(pages.map((p) => [p.path, p]));

const want = [['all tools', 'tools'], ...cat.tools.map((t) => [t.id, t.slug]), ...cat.cats.map((c) => [c.id, c.slug]), ...cat.pairs.map((p) => [p.slug, p.slug])];
ok(`every tool, category and conversion of the catalog has a page (${want.length})`, want.every(([, s]) => s && byPath.has(`/${s}`)), want.filter(([, s]) => !byPath.has(`/${s}`)));
all('status 200 and HTML', index, (p) => p.status !== 200 || !/^text\/html/.test(p.type));
all('a title of 20 to 66 characters', index.filter((p) => p.path !== '/privacy'), (p) => (p.title.length < 20 || p.title.length > 66) && `${p.title.length}: ${p.title}`);
all('a description of 70 to 160 characters', index, (p) => (p.desc.length < 70 || p.desc.length > 160) && `${p.desc.length}: ${p.desc}`);
const twice = (key) => { const m = new Map(); for (const p of index) m.set(p[key], [...(m.get(p[key]) || []), p.path]); return [...m.values()].filter((v) => v.length > 1); };
ok('no two pages share a title', !twice('title').length, twice('title'));
ok('no two pages share a description', !twice('desc').length, twice('desc'));
all('the canonical link is the page itself', index, (p) => p.canonical !== SITE + p.path && p.canonical);
all('link preview tags', index, (p) => (!p.og['og:title'] || !p.og['og:description'] || p.og['og:url'] !== p.canonical || p.og['og:image'] !== `${SITE}/og-card.png`) && p.og);
const heads = (p) => [...p.live.replace(/<main class="adv-only"[\s\S]*?<\/main>/, '').replace(/<footer[\s\S]*<\/footer>/, '').matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]));
all('one h1', index, (p) => heads(p).filter((n) => n === 1).length !== 1 && heads(p));
// An editor's h1 is under its window; every other page starts with it.
all('headings in order', index, (p) => { const h = heads(p); return (h[0] !== 1 || h.some((n, i) => i && n > h[i - 1] + 1)) && h; });
all('pictures have a text', index, (p) => [...p.live.matchAll(/<img\b[^>]*>/g)].filter((m) => !/\salt="/.test(m[0])).map((m) => m[0]).join());
all('no em dash in the text', index.filter((p) => p.path !== '/'), (p) => /—/.test(p.live.replace(/<script[\s\S]*?<\/script>/g, '')));
const lists = new Set(['/tools', ...cat.cats.map((c) => `/${c.slug}`)]);
const visible = (h) => un(h.replace(/<(script|style|svg|noscript)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
const own = (p) => visible((p.live.match(/<main class="sx-main"[\s\S]*?<\/main>/) || p.live.match(/<main[\s\S]*?<\/main>/))[0]);
all('at least 120 words of its own', index, (p) => { const n = own(p).split(' ').length; return n < 120 && n; });
{
  // Pages must differ in substance: no two may share most of their five-word phrases.
  // (Lists show the same cards by nature, so they are left out.)
  const shingles = index.filter((p) => !lists.has(p.path)).map((p) => { const w = own(p).toLowerCase().split(/[^\p{L}\p{N}]+/u); return [p.path, new Set(w.slice(4).map((_, i) => w.slice(i, i + 5).join(' ')))]; });
  let worst = [0, ''];
  for (let i = 0; i < shingles.length; i++) for (let j = 0; j < i; j++) {
    const [a, A] = shingles[i], [b, B] = shingles[j];
    let same = 0; for (const x of A) if (B.has(x)) same++;
    const s = same / Math.min(A.size, B.size);
    if (s > worst[0]) worst = [s, `${a} and ${b}`];
  }
  console.log(`     closest two pages: ${(worst[0] * 100).toFixed(0)} % of five-word phrases shared, ${worst[1]}`);
  ok('no two tool pages share more than 40 % of their text', worst[0] <= 0.4, worst);
}

/* structured data */
all('structured data', index.filter((p) => p.path !== '/privacy'), (p) => {
  try {
    const list = [...p.html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].flatMap((m) => JSON.parse(m[1])['@graph']);
    const types = list.map((x) => x['@type']);
    if (/aggregateRating|"review"/i.test(JSON.stringify(list))) return 'ratings';
    if (p.path === '/') return !types.includes('WebSite') || !types.includes('SoftwareApplication') ? types : false;
    const crumbs = list.find((x) => x['@type'] === 'BreadcrumbList');
    if (!crumbs || crumbs.itemListElement.at(-1).item !== p.canonical || crumbs.itemListElement.some((x, i) => x.position !== i + 1 || !listed.includes(x.item))) return 'breadcrumb';
    if (list.some((x) => x.url && x.url !== p.canonical)) return 'url';
    const faq = list.find((x) => x['@type'] === 'FAQPage');
    const text = own(p);
    const squash = (s) => s.replace(/\s+/g, '');
    if (faq && !faq.mainEntity.every((q) => squash(text).includes(squash(q.name)) && squash(text).includes(squash(q.acceptedAnswer.text)))) return 'a question that is not on the page';
    return false;
  } catch (e) { return String(e.message || e); }
});

/* links, sitemap, robots, 404 */
const target = (from, href) => { const u = new URL(href, new URL(from, base)); return u.origin === new URL(base).origin ? u.pathname : null; };
const broken = new Set();
const edges = new Map(pages.map((p) => [p.path, new Set()]));
for (const p of pages) for (const l of p.links) {
  const t = target(p.path, l);
  if (t === null || /^\/download\//.test(t)) continue; // the server answers these (server/test.mjs)
  if (byPath.has(t)) edges.get(p.path).add(t); else if (!fs.existsSync(path.join(site, t))) broken.add(`${p.path} -> ${l}`);
}
ok('no broken links between pages', broken.size === 0, [...broken]);
const reach = new Set(['/']), depth = new Map([['/', 0]]);
for (const p of reach) for (const t of edges.get(p) || []) if (!reach.has(t)) { reach.add(t); depth.set(t, depth.get(p) + 1); }
ok('every page is reached from the home page by plain links, in at most two steps', index.every((p) => depth.get(p.path) <= 2), index.filter((p) => !(depth.get(p.path) <= 2)).map((p) => p.path));
ok(`the sitemap lists exactly the indexable pages (${listed.length})`, new Set(listed).size === listed.length && listed.length === index.length && index.every((p) => listed.includes(p.canonical)), { more: listed.filter((l) => !index.some((p) => p.canonical === l)), less: index.filter((p) => !listed.includes(p.canonical)).map((p) => p.path) });
const robots = fs.readFileSync(path.join(site, 'robots.txt'), 'utf8');
ok('robots.txt names the sitemap and blocks no page', robots.includes(`Sitemap: ${SITE}/sitemap.xml`) && ![...robots.matchAll(/Disallow: (\S+)/g)].some((m) => index.some((p) => p.path.startsWith(m[1]))));
const lost = await get('/no-such-page'), deep = await get('/a/b/no-such-page');
ok('an unknown address answers 404 with a page that is not indexed', lost.status === 404 && deep.status === 404 && lost.noindex && lost.links.includes('/tools') && lost.links.every((l) => l.startsWith('/')), lost.status);
const dup = await get('/merge-pdf.html');
ok('/merge-pdf.html leads to /merge-pdf', dup.status === 307);
const manifest = JSON.parse(fs.readFileSync(path.join(site, 'manifest.webmanifest'), 'utf8'));
ok('the app shortcuts point at pages', manifest.shortcuts.every((s) => byPath.has(s.url.slice(1))), manifest.shortcuts.map((s) => s.url));
{
  const left = [];
  let named = 0;
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (!/\.(wasm|gz|png|woff2|pack|heic)$/.test(e.name)) { const t = fs.readFileSync(f, 'utf8'); if (t.includes('workers.dev') || t.includes(SITE.replace(/^https:\/\//, ''))) left.push(path.relative(moved, f)); if (t.includes('https://example.com')) named++; } } };
  walk(moved);
  ok(`with SITE set, no file keeps the old address (${named} files name the new one)`, left.length === 0 && named > 200, left);
}

/* ------------------------------------------------------------------ in a browser */
if (pi < 0 || process.argv[pi + 1] !== 'text') {
  const b = await launch();
  const shots = process.env.SHOTS;
  const open = async (o = {}) => { const p = await b.page({ width: 1880, height: 975, theme: 'light', ...o }); p.wait = async (e, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { try { if (await Promise.race([p.ev(`Boolean(${e})`), p.sleep(2000)])) return true; } catch { /* the page is changing */ } await p.sleep(60); } return false; }; return p; };
  const ready = (path) => `document.readyState === 'complete' && document.documentElement.classList.contains('sx-ready') && location.pathname === ${JSON.stringify(path)}`;
  const giveFiles = async (p, list) => {
    const { result } = await b.send('Runtime.evaluate', { expression: 'document.querySelector("#sx-tool input[type=file]")' }, p.sessionId);
    await b.send('DOM.setFileInputFiles', { files: list, objectId: result.objectId }, p.sessionId);
  };
  // Each part has its own tab. The service worker is tried last, on its own: with it every address is answered by index.html.
  const tab = async () => { const p = await open(); await b.send('Network.enable', {}, p.sessionId); await b.send('Network.setBypassServiceWorker', { bypass: true }, p.sessionId); return p; };

  /* every tool page: the right tool, the app's own h1 equal to the page's, and the options the text names */
  const words = loadText();
  const T0 = Date.now(), took = (n) => console.log(`     ${n}: ${((Date.now() - T0) / 1000).toFixed(0)} s`);
  const visit = [...cat.tools.map((t) => ({ path: `/${t.slug}`, t, w: words.get(`tool:${t.id}`) })), ...cat.pairs.map((c) => ({ path: `/${c.slug}`, c, w: words.get(`pair:${c.slug}`) }))];
  const wrong = { open: [], h1: [], opts: [], title: [], read: [] };
  const errors = [];
  const queue = part('open') ? [...visit] : [];
  await Promise.all([0].map(async () => { // one tab: a page in a hidden tab waits to be shown before it draws the tool
    const p = await tab();
    for (let v = queue.shift(); v; v = queue.shift()) {
      await b.send('Page.navigate', { url: new URL(v.path, base).href }, p.sessionId);
      const editor = v.t && v.t.layout === 'editor';
      const up = await p.wait(`${ready(v.path)} && document.querySelector(${JSON.stringify(editor ? '.sx-editor-mount *' : '#sx-tool .sx-wb *')})`);
      if (!up) { wrong.open.push([v.path, await p.ev('[document.readyState, document.documentElement.className, location.href, document.visibilityState, document.querySelector("#sx-tool")?.innerHTML.length]')]); continue; }
      const got = await p.ev(`(() => { const h = [...document.querySelectorAll('h1')].filter((x) => x.getClientRects().length); const s = document.querySelector('#sx-tool'); return { h: h.map((x) => (x.firstChild || {}).textContent), title: document.title, read: !!document.querySelector('#sx-read section h2'), text: [s.textContent, ...[...s.querySelectorAll('[aria-label],[placeholder],[title]')].map((x) => [x.ariaLabel, x.placeholder, x.title].join(' '))].join(' ') }; })()`);
      if (!editor && (got.h.length !== 1 || got.h[0] !== (v.t || v.c).name)) wrong.h1.push([v.path, got.h]);
      if (got.title !== byPath.get(v.path).title) wrong.title.push([v.path, got.title]);
      if (!got.read) wrong.read.push(v.path);
      // The converter's options depend on the file, and an editor's are inside it.
      if (v.t && !editor && v.t.id !== 'convert-any') {
        const have = got.text.toLowerCase().replace(/\s+/g, ' ');
        for (const [n] of v.w.o) for (const part of n.split(/, | and (?=[A-Z])/)) if (!have.includes(part.toLowerCase())) wrong.opts.push(`${v.path}: ${part}`);
      }
      errors.push(...p.errors.splice(0).map((e) => `${v.path}: ${e}`));
    }
  }));
  took('open');
  if (part('open')) {
  ok(`every tool page opens its tool (${visit.length})`, !wrong.open.length, wrong.open);
  ok('the tool shows one h1, the page\'s own', !wrong.h1.length, wrong.h1);
  ok('the page keeps its title and its text', !wrong.title.length && !wrong.read.length, [wrong.title, wrong.read]);
  ok('the options in the text are on the screen', !wrong.opts.length, wrong.opts);
  ok('no errors in the console', !errors.length, errors);
  }

  /* the tools work from their addresses */
  const fx = path.join(tmp, 'fx');
  fs.mkdirSync(fx);
  await makeFixtures(fx);
  const find = (ext) => { const f = fs.readdirSync(fx).find((x) => x.endsWith(`.${ext}`)); return f && path.join(fx, f); };
  const p = await tab();
  const at = async (pth) => { await b.send('Page.navigate', { url: new URL(pth, base).href }, p.sessionId); return p.wait(ready(pth.replace(/[?#].*/, ''))); };
  const run = async (label) => p.ev(`(() => { const x = [...document.querySelectorAll('#sx-tool button')].find((e) => e.getClientRects().length && !e.disabled && e.textContent.trim().startsWith(${JSON.stringify(label)})); if (!x) return false; x.click(); return true; })()`);
  if (part('work')) {
  await at('/rotate-pdf');
  await giveFiles(p, [find('pdf')]);
  await p.wait('[...document.querySelectorAll("#sx-tool button")].some((x) => /^Rotate/.test(x.textContent.trim()) && !x.disabled)');
  await p.sleep(500);
  await run('Rotate');
  ok('/rotate-pdf rotates a PDF', await p.wait('[...document.querySelectorAll("#sx-tool button, #sx-tool a")].some((x) => /^Download/.test(x.textContent.trim()) && x.getClientRects().length)'));
  await at('/word-counter');
  await p.ev('document.querySelector("#sx-tool textarea").focus()');
  await p.type('one two three four');
  ok('/word-counter counts', await p.wait('/Words4Characters/.test(document.querySelector("#sx-tool").textContent)'), await p.ev('document.querySelector("#sx-tool").textContent.slice(0, 400)'));

  }

  /* every conversion: the target is picked, and the converter really does it */
  if (part('convert')) {
  await at('/file-converter');
  for (const [from, to] of [['png', 'webp'], ['zip', '7z'], ['ttf', 'woff2']]) { // made by the engine, as convert-matrix does
    const b64 = await p.ev(`(async () => { const bin = Uint8Array.from(atob(${JSON.stringify(fs.readFileSync(find(from)).toString('base64'))}), (c) => c.charCodeAt(0)); const r = await OXI_CONVERT.convert(new File([bin], 'made.${from}'), '${to}'); const f = [r].flat(3).map((x) => x.blob || x.file || (x.files || x.outputs || [])[0] || x)[0]; const u = new Uint8Array(await (f.blob || f).arrayBuffer()); let t = ''; for (const c of u) t += String.fromCharCode(c); return btoa(t); })()`);
    fs.writeFileSync(path.join(fx, `made.${to}`), Buffer.from(b64, 'base64'));
  }
  const src = { jpg: 'jpg', excel: 'xlsx', markdown: 'md' };
  const badPick = [], badRun = [], noFile = [];
  const pairs = [...cat.pairs];
  await Promise.all([0].map(async () => {
    const q = await tab();
    for (let c = pairs.shift(); c; c = pairs.shift()) {
      const ext = c.slug.split('-to-')[0];
      const file = ext === 'heic' ? path.join(siteDir, 'editors/sample-photo.heic') : find(src[ext] || ext) || (ext === 'jpg' && find('jpeg'));
      if (!file) { noFile.push(c.slug); continue; }
      await b.send('Page.navigate', { url: new URL(`/${c.slug}`, base).href }, q.sessionId);
      await q.wait(`${ready(`/${c.slug}`)} && document.querySelector('#sx-tool input[type=file]')`);
      await giveFiles(q, [file]);
      const label = await q.wait('[...document.querySelectorAll("#sx-tool button")].some((x) => /^Convert\\b/.test(x.textContent.trim()) && !x.disabled && x.getClientRects().length)', 20000) && await q.ev('[...document.querySelectorAll("#sx-tool button")].find((x) => /^Convert\\b/.test(x.textContent.trim()) && !x.disabled && x.getClientRects().length).textContent.trim()');
      if (!label) { badPick.push([c.slug, 'no Convert button']); continue; }
      await q.ev('[...document.querySelectorAll("#sx-tool button")].find((x) => /^Convert\\b/.test(x.textContent.trim()) && !x.disabled && x.getClientRects().length).click()');
      const res = await q.ev(`(async () => { for (let i = 0; i < 900; i++) { const t = document.querySelector('#sx-tool').innerText; const names = t.match(/\\S+\\.(jpe?g|png|webp|pdf|html|md|epub|xlsx|json|docx|mp4|mp3|wav|zip|woff2|ttf)\\b/g) || []; if (/E-[A-Z]+-[A-Z-]+/.test(t)) return 'error ' + t.match(/E-[A-Z]+-[A-Z-]+/)[0]; if ([...document.querySelectorAll('#sx-tool button, #sx-tool a')].some((x) => /^Download/.test(x.textContent.trim()) && x.getClientRects().length)) return names.join(' '); await new Promise((r) => setTimeout(r, 100)); } return 'nothing after 90 s'; })()`);
      const outExt = { jpeg: 'jpe?g', markdown: 'md' }[c.format] || c.format;
      if (!new RegExp(`\\.${outExt}\\b`).test(res)) badRun.push([c.slug, res]);
    }
  }));
  ok(`every conversion page has its target picked and converts a file (${cat.pairs.length - noFile.length})`, !badPick.length && !badRun.length, [badPick, badRun]);
  ok('a file to try for every conversion', !noFile.length, noFile);

  took('convert');
  }

  /* addresses in the app */
  if (part('app')) {
  await b.send('Page.bringToFront', {}, p.sessionId); // the parts before opened other tabs, and a tab behind them is never painted
  await at('/');
  ok('the home page is the home page', (await p.ev('document.title')) === byPath.get('/').title && await p.ev('!document.querySelector("#sx-home").hidden'));
  await p.ev('window.__same = 1; document.querySelector(\'#sx-popular a[href="./merge-pdf"]\').click()');
  ok('a click shows the page\'s own address without loading it anew', await p.wait('location.pathname === "/merge-pdf" && document.querySelector("#sx-tool h1")?.textContent.startsWith("Merge PDF")') && await p.ev('window.__same === 1 && !location.hash'));
  ok('its text follows', await p.wait('/How to use Merge PDF/.test(document.querySelector("#sx-read").textContent)'));
  ok('the canonical link follows', (await p.ev('document.querySelector("link[rel=canonical]").href')) === `${SITE}/merge-pdf`);
  await p.ev('document.querySelector(\'.sx-crumbs a[href="./pdf-tools"]\').click()');
  ok('the breadcrumb opens the category', await p.wait('location.pathname === "/pdf-tools" && document.querySelector("#sx-list-title").textContent === "PDF tools"'), await p.ev('[location.pathname, document.querySelector("#sx-list-title").textContent]'));
  await p.ev('history.back()');
  ok('Back returns to the tool', await p.wait('location.pathname === "/merge-pdf" && !document.querySelector("#sx-tool").hidden'));
  await p.ev('history.back()');
  ok('Back again returns home', await p.wait('location.pathname === "/" && !document.querySelector("#sx-home").hidden'));
  await p.ev('history.forward()');
  ok('Forward', await p.wait('location.pathname === "/merge-pdf" && !document.querySelector("#sx-tool").hidden'));
  await b.send('Page.reload', {}, p.sessionId);
  await p.sleep(300);
  ok('reload keeps the tool', await p.wait(`${ready('/merge-pdf')} && document.querySelector('#sx-tool h1')`));
  await at('/#/t/pdf-merge');
  ok('an old link opens the tool and shows its address', await p.wait('location.pathname === "/merge-pdf" && !location.hash && document.querySelector("#sx-tool h1")'), await p.ev('location.href'));
  await at('/');
  await p.ev('location.hash = "#/c/image"');
  ok('an old category link too', await p.wait('location.pathname === "/image-tools" && !location.hash'), await p.ev('location.href'));
  await at('/merge-pdf');
  ok('recent tools remember it', (await p.ev('localStorage.getItem("oxi-recent")')).includes('pdf-merge'));
  await p.key('k', { meta: true, code: 75 });
  await p.wait('document.querySelector("dialog[open] input")');
  await p.type('compress pdf');
  await p.sleep(400);
  await p.key('Enter', { code: 13, text: '\r' });
  ok('the command palette opens a page', await p.wait('location.pathname === "/compress-pdf" && document.querySelector("#sx-tool h1")?.textContent.startsWith("Compress PDF")'), await p.ev('location.href'));
  await p.ev('document.querySelector("[data-set-mode=advanced]").click()');
  ok('For developers opens from a tool page', await p.wait('document.documentElement.dataset.mode === "advanced" && location.pathname === "/" && document.querySelector("#advanced .hero__title").getClientRects().length'), await p.ev('location.href'));
  await p.ev('document.querySelector(".nav-back").click()');
  ok('and back to the tool', await p.wait('location.pathname === "/compress-pdf" && document.documentElement.dataset.mode === "simple"'), await p.ev('location.href'));
  await p.ev('localStorage.removeItem("oxi-mode")');
  ok('no errors on the way', !p.errors.length, p.errors);

  took('app');
  }

  /* offline: with the service worker, network gone */
  if (part('offline')) {
  const o = await open();
  await b.send('Page.navigate', { url: new URL('/split-pdf', base).href }, o.sessionId);
  await o.wait('navigator.serviceWorker.controller || navigator.serviceWorker.ready.then(() => false)', 5000);
  await o.ev('navigator.serviceWorker.ready.then(() => 1)');
  await b.send('Page.reload', {}, o.sessionId);
  await o.wait('document.readyState === "complete" && navigator.serviceWorker.controller');
  srv.setEnabled(false);
  await b.send('Page.navigate', { url: new URL('/rotate-pdf', base).href }, o.sessionId);
  ok('offline, a tool\'s address opens the tool', await o.wait(`${ready('/rotate-pdf')} && document.querySelector('#sx-tool h1')?.textContent.startsWith('Rotate')`), await o.ev('[location.href, document.title]'));
  await b.send('Page.navigate', { url: new URL('/png-to-webp', base).href }, o.sessionId);
  ok('offline, a conversion too', await o.wait(`${ready('/png-to-webp')} && document.querySelector('#sx-tool h1')?.textContent.startsWith('PNG to WebP')`), await o.ev('[location.href, document.title]'));
  srv.setEnabled(true);
  await b.send('Page.navigate', { url: new URL('/no-such-page', base).href }, o.sessionId);
  await o.wait('document.readyState === "complete"');
  await o.sleep(500);
  console.log(`     an unknown address with the app installed: ${await o.ev('document.title')}`);

  }

  /* without JavaScript */
  if (part('nojs')) {
  const n = await tab();
  await b.send('Emulation.setScriptExecutionDisabled', { value: true }, n.sessionId);
  const plain = [];
  for (const pth of ['/', '/tools', '/pdf-tools', '/merge-pdf', '/png-to-webp', '/image-editor', '/qr-code-generator']) {
    await n.go(new URL(pth, base).href, 500);
    const { root } = await b.send('DOM.getDocument', {}, n.sessionId);
    const box = async (sel) => { const { nodeId } = await b.send('DOM.querySelector', { nodeId: root.nodeId, selector: sel }, n.sessionId); if (!nodeId) return false; try { const { model } = await b.send('DOM.getBoxModel', { nodeId }, n.sessionId); return model.width > 100 && model.height > 10; } catch { return false; } };
    const list = pth === '/' ? ['#sx-title', '#sx-popular a', '#sx-cats a', '.sx-nojs'] : /tools$/.test(pth) ? ['#sx-list h1', '#sx-grid .sx-card__main', '#sx-read p'] : ['h1', '#sx-read ol', '.sx-read__links', '.sx-nojs'];
    for (const s of list) if (!(await box(s))) plain.push(`${pth} ${s}`);
    if (shots) await n.shot(`${shots}/nojs${pth === '/' ? '-home' : pth.replace('/', '-')}.png`);
  }
  ok('without JavaScript the text and the links are there', !plain.length, plain);
  }
  took('all');
  b.close();
}
await srv.close();
console.log(`seo-check: ${pass} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
