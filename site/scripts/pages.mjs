// Gives every tool, category and common conversion its own address on the website, and writes the sitemap and 404 page.
//
//   node site/scripts/pages.mjs target/site        (server/deploy.sh runs it on the staged copy, before the stamp)
//
// Sources: the catalog the app itself uses (site/simple-catalog.js: names, categories, addresses, conversions), the
// engine's format lists, index.html as the shell, and the words in pages-text.txt. It stops with an error when a tool,
// category or conversion has no words, so a new tool cannot go online without its page. scripts/dev/seo-check.mjs
// checks the result. The desktop app and a plain checkout never run this: they keep #/t/pdf-merge addresses.
//
// Why flat addresses such as /merge-pdf: one level deep, so every relative file address (scripts, engine/, editors/,
// the service worker's scope) means the same on each page. Cloudflare serves merge-pdf.html at /merge-pdf.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SITE = 'https://oxibench.foysalplanck.workers.dev'; // server/deploy.sh puts another address in its place everywhere
const BRAND = 'Oxibench';

/* ------------------------------------------------------------------ sources */
/** The catalog and format lists, read by running the site's own files with a document that does nothing. */
export function loadCatalog(site) {
  const any = () => new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => '' : any()), apply: any, construct: any, set: () => true });
  const w = {
    console, URL, TextEncoder, TextDecoder, setTimeout: () => 0, clearTimeout: () => 0, setInterval: () => 0, document: any(),
    navigator: { onLine: true }, location: new URL('http://x/'), addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }), localStorage: { getItem: () => null },
  };
  w.window = w;
  vm.createContext(w);
  for (const f of ['simple-catalog.js', 'simple-engine-wasm.js', 'shell/formats.js']) vm.runInContext(fs.readFileSync(path.join(site, f), 'utf8'), w, { filename: f });
  return { tools: w.OXI_TOOLS, cats: w.OXI_CATS, pairs: w.OXI_PAIRS, navIcons: w.OXI_NAV_ICONS, glyphs: w.OXI_GLYPHS, specs: w.OXI_WASM_BRIDGE.SPECS };
}

export function loadText(file = path.join(here, 'pages-text.txt')) {
  const map = new Map();
  let cur = null;
  fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    if (!line.trim() || line.startsWith('//')) return;
    const bad = (why) => { throw new Error(`pages-text.txt:${i + 1}: ${why}`); };
    const head = line.match(/^#(all|cat|pair)?(?: (\S+))?$/);
    if (head) {
      const key = head[1] === 'all' ? 'all' : `${head[1] || 'tool'}:${head[2]}`;
      if (map.has(key)) bad(`${key} is there twice`);
      map.set(key, (cur = { s: [], o: [], l: [], q: [], p: [] }));
      return;
    }
    const m = line.match(/^(t|d|in|out|s|o|l|q|p) (.+)$/);
    if (!m || !cur) bad('not a line this file knows');
    const [, k, v] = m;
    if (k === 'o') { const c = v.indexOf(': '); if (c < 0) bad('an option needs "Name: text"'); cur.o.push([v.slice(0, c), v.slice(c + 2)]); }
    else if (k === 'q') { const [q, a] = v.split(' | '); if (!a) bad('a question needs " | answer"'); cur.q.push([q, a]); }
    else if (Array.isArray(cur[k])) cur[k].push(v);
    else cur[k] = v;
  });
  return map;
}

/* ------------------------------------------------------------------ html */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const use = (id) => `<svg aria-hidden="true" class="sx-i" width="16" height="16"><use href="#${id}"/></svg>`;
const icon = (paths, cls, size) => `<span class="sx-ico ${cls}${size ? ` sx-ico--${size}` : ''}"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths.map((d) => `<path d="${d}"/>`).join('')}</svg></span>`;
const ldScript = (...items) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': items }).replace(/</g, '\\u003c')}</script>`;

/** One replacement that must happen, so a change in index.html cannot silently drop a tag. */
function swap(html, from, to) {
  if (typeof from === 'string' ? !html.includes(from) : html.search(from) < 0) throw new Error(`index.html: nothing matches ${from}`);
  return html.replace(from, () => to);
}

export function buildPages(site) {
  const { tools, cats, pairs, navIcons, glyphs, specs } = loadCatalog(site);
  const text = loadText();
  const shell = fs.readFileSync(path.join(site, 'index.html'), 'utf8');
  if (shell.includes('data-pages')) throw new Error(`${site} already has its pages; stage it again first`);
  const catById = new Map(cats.map((c) => [c.id, c]));
  const url = (slug) => `${SITE}/${slug}`;
  const missing = [];
  const words = (key) => { const w = text.get(key); if (!w || !w.t || !w.d) { missing.push(key); return { t: '', d: '', s: [], o: [], l: [], q: [], p: [] }; } text.delete(key); return w; };

  /* Each page: { key (the app's view key), slug, name, cat, desc, w (words), tool?, pair? } */
  const pages = [];
  for (const t of tools) pages.push({ key: `tool:${t.id}`, slug: t.slug, name: t.name, cat: catById.get(t.cat), desc: t.desc, tool: t, w: words(`tool:${t.id}`) });
  for (const p of pairs) pages.push({ key: `tool:${p.tool}:${p.slug}`, slug: p.slug, name: p.name, cat: catById.get(p.cat), desc: p.desc, tool: tools.find((t) => t.id === p.tool), pair: p, w: words(`pair:${p.slug}`) });
  for (const c of cats) pages.push({ key: `cat:${c.id}`, slug: c.slug, name: c.name, cat: c, desc: c.desc, w: words(`cat:${c.id}`) });
  pages.push({ key: 'all', slug: 'tools', name: 'All tools', desc: '', w: words('all') });
  if (missing.length) throw new Error(`no words in pages-text.txt for: ${missing.join(', ')}`);
  if (text.size) throw new Error(`pages-text.txt has words for things that do not exist: ${[...text.keys()].join(', ')}`);
  const slugs = new Map();
  for (const p of pages) {
    if (!/^[a-z0-9-]+$/.test(p.slug || '')) throw new Error(`${p.key} has no address in simple-catalog.js`);
    if (slugs.has(p.slug) || fs.existsSync(path.join(site, p.slug)) || fs.existsSync(path.join(site, `${p.slug}.html`))) throw new Error(`the address /${p.slug} is taken (${p.key})`);
    slugs.set(p.slug, p);
  }

  const glyph = (t) => { const hit = glyphs.TOOL_GLYPH.find(([re]) => re.test(t.id)); return hit ? glyphs.G[hit[1]] : catById.get(t.cat).icon; };
  const badge = (t) => (t.badge ? `<span class="sx-badge sx-badge--${/new/i.test(t.badge) ? 'new' : t.cat === 'apple' ? 'local' : 'info'}">${esc(/^new$/i.test(t.badge) ? 'New' : t.badge)}</span>` : '');
  const card = (t, plain) => `<article class="sx-card ${catById.get(t.cat).cls}"><a href="./${t.slug}" class="sx-card__main" data-tool="${t.id}">${icon(glyph(t), catById.get(t.cat).cls, 'md')}<span class="sx-card__t"><span class="sx-card__n">${esc(t.name)}</span>${plain ? '' : badge(t)}</span><span class="sx-card__d">${esc(t.desc)}</span></a></article>`;

  /* The names of other tools in the text become links, once per page. */
  const named = pages.filter((p) => p.tool && p.name.includes(' ')).sort((a, b) => b.name.length - a.name.length);
  const nameRe = new RegExp(`(?<![\\w-])(${named.map((p) => p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\w-])`, 'g');
  const byName = new Map(named.map((p) => [p.name, p]));
  const linker = (page) => {
    const used = new Set([page.name]);
    return (s) => {
      let out = '', at = 0;
      for (const m of s.matchAll(nameRe)) {
        if (used.has(m[1])) continue;
        used.add(m[1]);
        out += `${esc(s.slice(at, m.index))}<a href="./${byName.get(m[1]).slug}">${esc(m[1])}</a>`;
        at = m.index + m[1].length;
      }
      return out + esc(s.slice(at));
    };
  };

  /* Related: pages that share rare words, words of the name counting most. Another category only with a shared name word. */
  const STOP = new Set('to and or of the for with from any file files add edit editor convert remove make text image images online'.split(' '));
  const toks = (x) => new Set((x.toLowerCase().match(/[a-z0-9]{2,}/g) || []).filter((y) => !STOP.has(y)).map((y) => y.replace(/^jpg$/, 'jpeg').replace(/(?<=[a-z]{3})s$/, '')));
  const bag = new Map(pages.filter((p) => p.tool).map((p) => [p, { name: toks(`${p.name} ${p.slug}`), all: toks(`${p.name} ${p.slug} ${p.pair ? '' : p.tool.tags}`) }]));
  const df = new Map();
  for (const b of bag.values()) for (const x of b.all) df.set(x, (df.get(x) || 0) + 1);
  const related = (page) => [...bag.keys()].filter((o) => o !== page).map((o) => {
    const a = bag.get(page), b = bag.get(o);
    let score = o.cat === page.cat ? 6 : 0;
    let named = o.cat === page.cat;
    for (const x of a.all) if (b.all.has(x) && (o.cat === page.cat || !/^(split|word|counter)$/.test(x) || (x === 'word' && ![page, o].some((p) => /word-count/.test(p.slug))))) {
      const rare = Math.log(bag.size / df.get(x));
      const n = Number(a.name.has(x)) + Number(b.name.has(x));
      score += rare * (0.3 + n);
      if (n === 2) named = true;
    }
    return [named ? score : 0, o];
  }).filter((x) => x[0] > 0).sort((a, b) => b[0] - a[0] || (a[1].slug < b[1].slug ? -1 : 1)).slice(0, 8).map((x) => x[1]);

  const takes = (p) => {
    if (p.w.in) return p.w.in;
    if (p.pair) return p.name.split(' to ')[0];
    const list = (specs[p.tool.id] || {}).accept;
    const ext = [...new Set((Array.isArray(list) ? list.join(',') : list || '').split(',').filter((x) => x.startsWith('.')).map((x) => x.slice(1).toUpperCase()))].filter((x) => !['HTM', 'MARKDOWN', 'OGA', 'TGZ', 'TZST', 'TXZ', 'TBZ', 'TBZ2'].includes(x));
    if (!ext.length) throw new Error(`pages-text.txt: ${p.key} needs an "in" line`);
    return ext.join(', ');
  };
  const gives = (p) => p.w.out || p.name.split(' to ')[1];

  /* ---------------------------------------------------------------- the readable part, #sx-read */
  const questions = (p, link) => (p.w.q.length ? `<section class="sx-read__wide"><h2>Questions</h2><div class="sx-read__qs">${p.w.q.map(([q, a]) => `<div><h3>${esc(q)}</h3><p>${link(a)}</p></div>`).join('')}</div></section>` : '');
  const linkList = (list) => `<ul class="sx-read__links">${list.map((o) => `<li><a href="./${o.slug}">${esc(o.name)}</a></li>`).join('')}</ul>`;
  const readTool = (p) => {
    const link = linker(p);
    const parts = [];
    parts.push(`<section><h2>How to ${p.pair ? 'convert' : p.tool.layout === 'editor' ? 'use the' : 'use'} ${esc(p.name)}</h2><ol>${p.w.s.map((s) => `<li>${link(s)}</li>`).join('')}</ol></section>`);
    parts.push(`<section><h2>Formats</h2><dl><dt>Takes</dt><dd>${esc(takes(p))}</dd><dt>Gives back</dt><dd>${esc(gives(p))}</dd></dl></section>`);
    if (p.w.o.length) parts.push(`<section><h2>Options</h2><dl>${p.w.o.map(([n, v]) => `<dt>${esc(n)}</dt><dd>${link(cap(v))}</dd>`).join('')}</dl></section>`);
    if (p.w.l.length) parts.push(`<section><h2>Good to know</h2><ul>${p.w.l.map((s) => `<li>${link(s)}</li>`).join('')}</ul></section>`);
    parts.push(questions(p, link));
    if (p.tool.cli && !p.pair && p.tool.layout !== 'editor') parts.push(`<section class="sx-read__wide"><h2>On the command line</h2><p>A command of the oxi program for this kind of job, without a browser:</p><pre><code>${esc(p.tool.cli)}</code></pre></section>`);
    parts.push(`<section class="sx-read__wide"><h2>Related tools</h2>${linkList(related(p))}</section>`);
    return parts.join('\n');
  };
  const readList = (p) => {
    const link = linker(p);
    const conv = pages.filter((o) => o.pair && (p.key === 'all' || p.key === 'cat:studio' || o.cat === p.cat));
    return `<section class="sx-read__wide"><h2>About ${esc(p.key === 'all' ? 'these tools' : p.cat.id === 'studio' ? 'the editors' : `the ${/^(AI|PDF|QR)/.test(p.cat.title) ? p.cat.title : p.cat.title.toLowerCase()}`)}</h2>${p.w.p.map((s) => `<p>${link(s)}</p>`).join('')}</section>
${conv.length ? `<section class="sx-read__wide"><h2>Common conversions</h2>${linkList(conv)}</section>` : ''}
${questions(p, link)}`;
  };

  /* ---------------------------------------------------------------- the shell around it */
  const sidebar = (p) => {
    const item = (href, key, label, paths, cls, n) => `<a href="${href}" class="sx-item${p.tool && key === `cat:${p.cat.id}` ? ' is-parent' : ''}" data-view="${key}"${p.key === key ? ' aria-current="page"' : ''}>${icon(paths, cls)}<span class="sx-item__t">${esc(label)}</span>${n ? `<span class="sx-count">${n}</span>` : ''}</a>`;
    return item('./', 'home', 'Home', navIcons.home, 'c-home') + item('./tools', 'all', 'All tools', navIcons.all, 'c-all', tools.length)
      + item('./#/recent', 'recent', 'Recent', navIcons.recent, 'c-recent') + item('./#/favorites', 'fav', 'Favorites', navIcons.fav, 'c-fav')
      + '<span class="label sx-nav__label">Categories</span>'
      + cats.map((c) => item(`./${c.slug}`, `cat:${c.id}`, c.name, c.icon, c.cls, tools.filter((t) => t.cat === c.id).length)).join('');
  };
  const noJs = '<noscript><p class="sx-nojs">The tools run in your browser and need JavaScript. Without it you can read these pages, but not open a file.</p></noscript>';

  function ld(p) {
    const crumbs = [['Home', SITE + '/']];
    if (p.tool) crumbs.push([p.cat.name, url(p.cat.slug)]);
    else if (p.key !== 'all') crumbs.push(['All tools', url('tools')]);
    crumbs.push([p.name, url(p.slug)]);
    const out = [{ '@type': 'BreadcrumbList', itemListElement: crumbs.map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })) }];
    if (p.tool) out.unshift({
      '@type': 'WebApplication', name: p.name, url: url(p.slug), description: p.w.d, applicationCategory: p.cat.id === 'media' || p.cat.id === 'image' ? 'MultimediaApplication' : p.cat.id === 'dev' ? 'DeveloperApplication' : 'UtilitiesApplication',
      operatingSystem: 'Any', browserRequirements: 'Requires JavaScript', isAccessibleForFree: true, offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, isPartOf: { '@id': `${SITE}/#website` },
    });
    else out.unshift({ '@type': 'CollectionPage', name: p.w.t, url: url(p.slug), description: p.w.d, isPartOf: { '@id': `${SITE}/#website` } });
    if (p.w.q.length) out.push({ '@type': 'FAQPage', mainEntity: p.w.q.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) });
    return ldScript(...out);
  }

  function render(p) {
    const home = p.key === 'home';
    let h = shell;
    h = swap(h, '<html lang="en" data-theme="dark">', `<html lang="en" data-theme="dark" data-mode="simple" data-pages data-page="${p.key}">`);
    h = swap(h, '<nav class="sx-nav" id="sx-nav" aria-label="Tool views and categories"></nav>', `<nav class="sx-nav" id="sx-nav" aria-label="Tool views and categories">${sidebar(p)}</nav>`);
    h = h.replaceAll('href="privacy.html"', 'href="./privacy"').replaceAll('<a class="brand" href="#top"', '<a class="brand" href="./"')
      .replaceAll('href="#/tools"', 'href="./tools"').replaceAll('href="#/recent"', 'href="./#/recent"').replace('href="#app" data-goto', 'href="./?mode=advanced#app" data-goto');
    const sec = (id) => { const m = shell.match(new RegExp(`<section class="[^"]*" id="${id}"[\\s\\S]*?</section>`)); return m[0].replaceAll('href="#/tools"', 'href="./tools"').replaceAll('href="#/recent"', 'href="./#/recent"'); };
    if (home) {
      const studio = tools.filter((t) => t.cat === 'studio');
      h = swap(h, 'id="sx-studio"></div>', `id="sx-studio">${studio.map((t) => `<a href="./${t.slug}" class="sx-studio__card" data-tool="${t.id}"><span class="sx-studio__body"><span class="sx-studio__t">${esc(t.name)}</span><span class="sx-studio__d">${esc(t.desc)}</span></span></a>`).join('')}</div>`);
      h = swap(h, 'id="sx-popular"></div>', `id="sx-popular">${tools.filter((t) => t.popular && t.cat !== 'studio').slice(0, 12).map((t) => card(t, true)).join('')}</div>`);
      h = swap(h, 'id="sx-cats"></div>', `id="sx-cats">${cats.filter((c) => c.id !== 'studio').map((c) => `<a href="./${c.slug}" class="sx-cat ${c.cls}" data-view="cat:${c.id}">${icon(c.icon, c.cls, 'md')}<span class="sx-cat__t">${esc(c.name)}</span><span class="sx-count">${tools.filter((t) => t.cat === c.id).length}</span><span class="sx-cat__d">${esc(c.desc)}</span></a>`).join('')}</div>`);
      h = swap(h, 'id="sx-all-link">All tools</a>', `id="sx-all-link">All ${tools.length} tools</a>`);
      h = swap(h, '<p class="sx-drop__safe">', `${noJs}<p class="sx-drop__safe">`);
      // The developer page shares this address; hidden here, its title is no second h1.
      h = swap(h, /<h1 class="hero__title reveal">([\s\S]*?)<\/h1>/, `<div role="heading" aria-level="1" class="hero__title reveal">${shell.match(/<h1 class="hero__title reveal">([\s\S]*?)<\/h1>/)[1]}</div>`);
      for (const id of ['sx-list', 'sx-tool']) h = swap(h, new RegExp(`<section class="[^"]*" id="${id}"[\\s\\S]*?</section>`), `<template data-sx>${sec(id)}</template>`);
      const desc = shell.match(/<meta name="description" content="([^"]+)"/)[1].replace(/&amp;/g, '&');
      return swap(h, '</head>', `${ldScript(
        { '@type': 'WebSite', '@id': `${SITE}/#website`, name: BRAND, url: `${SITE}/`, description: desc, inLanguage: 'en' },
        { '@type': 'SoftwareApplication', name: BRAND, url: `${SITE}/`, description: desc, applicationCategory: 'UtilitiesApplication', operatingSystem: 'Any (web), Windows, macOS, Linux', isAccessibleForFree: true, license: 'https://spdx.org/licenses/MIT.html', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } },
      )}\n</head>`);
    }

    /* head */
    const title = `${p.w.t} · ${BRAND}`;
    h = swap(h, /<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
    for (const n of ['name="description"', 'property="og:description"', 'name="twitter:description"']) h = swap(h, new RegExp(`<meta ${n} content="[^"]*">`), `<meta ${n} content="${esc(p.w.d)}">`);
    for (const n of ['property="og:title"', 'name="twitter:title"']) h = swap(h, new RegExp(`<meta ${n} content="[^"]*">`), `<meta ${n} content="${esc(p.w.t)}">`);
    h = swap(h, /<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${url(p.slug)}">`);
    h = swap(h, /<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${url(p.slug)}">`);
    h = swap(h, '</head>', `${ld(p)}\n</head>`);

    /* body: the developer page stays on the home page only, and so do the home sections (the app takes them from the
       templates when somebody goes there), so this page has one h1 and its own content. */
    h = swap(h, /<main class="adv-only" id="advanced">[\s\S]*?<\/main>\n/, '');
    h = swap(h, /<div class="wrap footer__inner adv-only">[\s\S]*?(?=<\/footer>)/, '');
    const keep = (id) => `<template data-sx>${sec(id)}</template>`;
    let body;
    if (p.tool) {
      const editor = p.tool.layout === 'editor';
      const look = p.pair ? catById.get(p.pair.cat) : p.cat;
      const inner = editor ? '<div class="sx-editor-mount"></div>' : `<div class="sx-tool ${look.cls}"><header class="sx-th">
<div class="sx-th__bar"><a class="sx-th__back" href="./${look.slug}">${use('i-back')}<span>${esc(look.name)}</span></a><nav class="sx-crumbs" aria-label="Breadcrumb"><a href="./">Home</a>${use('i-chevron-r')}<a href="./${look.slug}">${esc(look.name)}</a>${use('i-chevron-r')}<span aria-current="page">${esc(p.name)}</span></nav></div>
<div class="sx-th__head">${icon(p.pair ? look.icon : glyph(p.tool), look.cls, 'xl')}<div class="sx-th__txt"><h1>${esc(p.name)}${p.pair ? '' : badge(p.tool)}</h1><p>${esc(p.desc)}</p></div></div>
</header>${noJs}<div class="sx-wb"></div></div>`;
      body = `${keep('sx-home')}${keep('sx-list')}<section class="sx-page sx-page--tool" id="sx-tool">${inner}</section>
<article class="sx-page sx-read" id="sx-read">${editor ? `<header class="sx-read__wide"><h1>${esc(p.name)}</h1><p>${esc(p.desc)}</p>${noJs}</header>` : ''}
${readTool(p)}
</article>`;
      if (editor) h = swap(h, '<div class="sx simple-only" id="sx">', '<div class="sx simple-only is-editor" id="sx">');
    } else {
      let list = sec('sx-list').replace(' hidden>', '>');
      list = swap(list, '<h1 id="sx-list-title">All tools</h1>', `<h1 id="sx-list-title">${esc(p.cat ? p.cat.title : p.name)}</h1>`);
      list = swap(list, '<p id="sx-list-sub"></p>', `<p id="sx-list-sub">${esc(p.desc || `${tools.length} tools in ${cats.length} categories`)}</p>`);
      if (p.key !== 'all') list = swap(list, '<span class="sx-list__ico" id="sx-list-ico" hidden></span>', `<span class="sx-list__ico" id="sx-list-ico">${icon(p.cat.icon, p.cat.cls, 'lg')}</span>`);
      list = swap(list, 'id="sx-list-tools" hidden></div>', 'id="sx-list-tools"></div>');
      const inCat = (c) => tools.filter((t) => t.cat === c.id);
      list = swap(list, '<div class="sx-grid" id="sx-grid"></div>', p.key === 'all'
        ? `<div class="sx-groups" id="sx-grid">${cats.map((c) => `<section class="sx-group" aria-label="${esc(c.name)}"><header class="sx-group__h">${icon(c.icon, c.cls, 'sm')}<h2>${esc(c.name)}</h2><span class="sx-count">${inCat(c).length}</span><a class="sx-link" href="./${c.slug}" data-view="cat:${c.id}">Open${use('i-arrow')}</a></header><div class="sx-grid">${inCat(c).map((t) => card(t)).join('')}</div></section>`).join('')}</div>`
        : `<div class="sx-grid" id="sx-grid">${inCat(p.cat).sort((a, b) => Number(Boolean(b.popular)) - Number(Boolean(a.popular))).map((t) => card(t)).join('')}</div>`);
      body = `${keep('sx-home')}${list}<template data-sx>${sec('sx-tool')}</template>
<article class="sx-page sx-read" id="sx-read">
${readList(p)}
</article>`;
    }
    return swap(h, /(<main class="sx-main" id="sx-view">)[\s\S]*?<\/main>/, `<main class="sx-main" id="sx-view">${body}</main>`);
  }

  const files = new Map();
  for (const p of pages) files.set(`${p.slug}.html`, render(p));
  files.set('index.html', render({ key: 'home' }));

  /* 404: found at any depth, so its addresses start at the root. */
  files.set('404.html', `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Page not found · ${BRAND}</title>
<meta name="robots" content="noindex">
<meta name="color-scheme" content="dark light">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="stylesheet" href="/styles.css">
<link rel="stylesheet" href="/simple.css">
<script src="/privacy.js"></script>
</head>
<body>
<main class="prv">
  <p><a class="sx-link" href="/">${BRAND}</a></p>
  <h1>There is no page here</h1>
  <p>The address may be old or have a typing mistake in it. Your files are not affected.</p>
  <p><a class="btn btn--primary" href="/tools">See all tools</a></p>
  <h2>Or pick a category</h2>
  <ul>${cats.map((c) => `<li><a href="/${c.slug}">${esc(c.name)}</a>: ${esc(c.desc)}</li>`).join('')}</ul>
</main>
</body>
</html>
`);

  const listed = ['', 'tools', ...cats.map((c) => c.slug), ...tools.map((t) => t.slug), ...pairs.map((p) => p.slug), 'privacy'];
  files.set('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${listed.map((s) => `  <url><loc>${url(s)}</loc></url>`).join('\n')}\n</urlset>\n`);

  const manifest = JSON.parse(fs.readFileSync(path.join(site, 'manifest.webmanifest'), 'utf8'));
  for (const s of manifest.shortcuts) {
    const t = tools.find((x) => s.url === `./#/t/${x.id}`);
    if (!t) throw new Error(`manifest.webmanifest: no tool for the shortcut ${s.url}`);
    s.url = `./${t.slug}`;
  }
  files.set('manifest.webmanifest', `${JSON.stringify(manifest, null, 2)}\n`);
  return { files, pages, listed };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const site = path.resolve(process.argv[2] || '');
  if (!process.argv[2] || site === path.resolve(here, '..')) { console.error('usage: node site/scripts/pages.mjs <staged site folder>'); process.exit(2); }
  const { files, listed } = buildPages(site);
  for (const [name, body] of files) fs.writeFileSync(path.join(site, name), body);
  console.log(`pages: ${listed.length} addresses in the sitemap, and 404.html`);
}
