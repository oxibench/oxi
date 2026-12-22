// Shell checks, round 3 (2026-12-22): catalog blurbs that fit their cards, no layout shift from the sidebar, the
// short Simple-mode footer, the install offer, one ⌘S wording, a search with no match, and landmarks.
// node site/scripts/dev/shell-r3.mjs   (server on BASE, default http://localhost:8101/; SHOTS=<dir> saves images)
import { launch } from './shell-cdp.mjs';

const base = (process.env.BASE || 'http://localhost:8101/') + '?mode=simple';
const shots = process.env.SHOTS;
const b = await launch();
let fails = 0;
setTimeout(() => { console.log('FAIL timed out'); process.exit(1); }, 400000);
const ok = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' ' + extra : ''}`); if (!cond) fails++; };
const errors = [];
// The same URL again only moves the hash: leave first, so the page really loads again.
const reload = async (p, url, ms) => { await p.go('about:blank', 50); await p.go(url, ms); };
const front = (p) => b.send('Page.bringToFront', {}, p.sessionId);
const shot = async (p, name) => { await front(p); if (shots) await p.shot(`${shots}/${name}.png`, false); };
const click = async (p, selector) => {
  await front(p);
  const r = await p.ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ block: 'center', behavior: 'instant' }); const b = e.getBoundingClientRect(); const x = b.left + b.width / 2, y = b.top + b.height / 2; const top = document.elementFromPoint(x, y); return { x, y, onTop: e === top || e.contains(top), w: b.width, h: b.height }; })()`);
  if (!r || !r.w) return null;
  await p.sleep(80);
  for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 }, p.sessionId);
  await p.sleep(250);
  return r;
};

/* ---------- desktop */
let p = await b.page({ width: 1440, height: 900, theme: 'light' });
await p.go(base + '#/tools', 1500);
const clamped = await p.ev(`[...document.querySelectorAll('.sx-card__main')].filter((a) => { const d = a.querySelector('.sx-card__d'); return d && d.scrollHeight > d.clientHeight + 1; }).map((a) => a.dataset.tool).filter((id) => window.OXI_SHELL.byId.get(id).cat !== 'apple')`);
ok('no tool blurb is cut off on its card (1440 px)', clamped.length === 0, JSON.stringify(clamped));

await p.go(base + '#/', 1500);
const main = await p.ev(`(() => {
  const mains = [...document.querySelectorAll('main, [role=main]')].filter((m) => m.getClientRects().length);
  const navs = [...document.querySelectorAll('nav')].filter((n) => n.getClientRects().length).map((n) => n.getAttribute('aria-label'));
  return { n: mains.length, id: mains[0] && mains[0].id, side: !!(mains[0] && mains[0].querySelector('#sx-side')), navs };
})()`);
ok('one visible <main>, holding the page and not the sidebar', main.n === 1 && main.id === 'sx-view' && !main.side, JSON.stringify(main));
ok('every visible nav has a distinct label', main.navs.every(Boolean) && new Set(main.navs).size === main.navs.length, JSON.stringify(main.navs));
await b.send('Accessibility.enable', {}, p.sessionId);
const ax = (await b.send('Accessibility.getFullAXTree', {}, p.sessionId)).nodes.filter((n) => !n.ignored);
const roles = (r) => ax.filter((n) => n.role?.value === r);
const byIdAx = new Map(ax.map((n) => [n.nodeId, n]));
const inside = (n, id) => (n.childIds || []).some((c) => c === id || (byIdAx.get(c) && inside(byIdAx.get(c), id)));
const mainAx = roles('main')[0];
ok('accessibility tree: one main, the sidebar outside it, a footer landmark', roles('main').length === 1 && roles('complementary').length >= 1 && !inside(mainAx, roles('complementary')[0].nodeId) && roles('contentinfo').length === 1, `main ${roles('main').length}, contentinfo ${roles('contentinfo').length}`);

await front(p);
await reload(p, base + '#/', 1200);
await p.key('Tab', { code: 9, codeName: 'Tab' });
await p.key('Enter', { code: 13, codeName: 'Enter', text: '\r' });
await p.sleep(200);
ok('"Skip to content" lands on the page heading inside main', await p.ev(`document.activeElement.id === 'sx-title' && !!document.activeElement.closest('main')`));

/* ---------- footer */
const foot = await p.ev(`(() => { const f = document.querySelector('.footer'); return { h: Math.round(f.getBoundingClientRect().height), text: f.innerText }; })()`);
ok('Simple mode has a short footer (desktop)', foot.h < 140, `${foot.h}px`);
ok('footer keeps For developers, Source, Security and licences, not the developer columns', ['For developers', 'Source', 'Security', 'MIT', 'Apache-2.0'].every((t) => foot.text.includes(t)) && !foot.text.includes('Engine API'));
await p.ev('scrollTo({ top: document.body.scrollHeight, behavior: "instant" })'); await shot(p, 'footer-1440-light');
await click(p, '.footer__links [data-set-mode="advanced"]');
const adv = await p.ev(`(() => ({ mode: document.documentElement.dataset.mode, cols: !!document.querySelector('.footer__cols').getClientRects().length, mains: [...document.querySelectorAll('main')].filter((m) => m.getClientRects().length).map((m) => m.id) }))()`);
ok('Advanced mode keeps the developer footer, with its own main', adv.mode === 'advanced' && adv.cols && adv.mains.join() === 'advanced', JSON.stringify(adv));

/* ---------- sidebar shift */
for (const [w, h] of [[1440, 900], [1280, 720]]) {
  const q = await b.page({ width: w, height: h });
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__shifts = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) for (const s of e.sources) window.__shifts.push(String(s.node && s.node.className)); }).observe({ type: 'layout-shift', buffered: true });` }, q.sessionId);
  for (const run of ['first', 'second']) {
    await q.go(base + '#/', 2000);
    const s = await q.ev('window.__shifts.filter((c) => /sx-side/.test(c))');
    ok(`no layout shift in the sidebar on load (${w}×${h}, ${run} load)`, s.length === 0, JSON.stringify(s));
  }
  errors.push(...q.errors);
}
ok('"For developers" is painted once the app is ready', await p.ev(`getComputedStyle(document.querySelector('.sx-side__dev')).visibility !== 'hidden'`));

/* ---------- install offer */
const offer = `(() => { const x = document.querySelector('#sx-install'); return { shown: !!x.getClientRects().length, help: !!document.querySelector('#sx-install-help').getClientRects().length }; })()`;
await reload(p, base + '#/', 1200);
await p.ev(`localStorage.removeItem('oxi-install')`);
await reload(p, base + '#/', 1200);
// Read in the same turn as the offer is taken away, so this Chrome's own (late) event cannot slip in between.
ok('no install offer when the browser offers none', !(await p.ev(`(window.OXI_INSTALL_EVENT = null, window.dispatchEvent(new Event('oxi-install')), ${offer})`)).shown);
const fake = (outcome) => p.ev(`(() => { window.__prompted = 0; const e = new Event('beforeinstallprompt', { cancelable: true }); e.prompt = () => { window.__prompted++; return Promise.resolve(); }; e.userChoice = Promise.resolve({ outcome: '${outcome}' }); window.dispatchEvent(e); return e.defaultPrevented; })()`);
ok('the browser\'s own install bar is held back', await fake('dismissed'));
ok('"Install app" appears in the footer', (await p.ev(offer)).shown);
await p.ev('scrollTo({ top: document.body.scrollHeight, behavior: "instant" })'); await shot(p, 'install-1440-light');
const hit = await click(p, '#sx-install-btn');
ok('a real click opens the install prompt', hit && hit.onTop && (await p.ev('window.__prompted')) === 1);
ok('saying no hides the offer', !(await p.ev(offer)).shown);
await reload(p, base + '#/', 1200); await fake('accepted');
ok('the "no" is remembered after a reload', !(await p.ev(offer)).shown);
await p.ev(`localStorage.removeItem('oxi-install')`);
await reload(p, base + '#/', 1200); await fake('accepted');
await click(p, '#sx-install-x');
ok('the × stops the offer and is remembered', !(await p.ev(offer)).shown && (await p.ev(`localStorage.getItem('oxi-install')`)) === 'no');
await p.ev(`localStorage.removeItem('oxi-install')`);
await reload(p, base + '#/', 1200); await fake('accepted');
await p.ev(`window.dispatchEvent(new Event('appinstalled'))`);
ok('hidden once installed', !(await p.ev(offer)).shown);
errors.push(...p.errors);

/* ---------- ⌘S says the same in every editor */
const said = {};
for (const id of ['image-editor', 'video-editor', 'pdf-editor', 'audio-editor', 'sheet-editor', 'doc-editor']) {
  const q = await b.page({ width: 1440, height: 900 });
  await front(q);
  await q.go(base + '#/t/' + id, 2500);
  await q.ev(`[...document.querySelectorAll('#sx-tool button')].find((x) => /sample/i.test(x.textContent) && x.getClientRects().length)?.click()`);
  await q.sleep(3500);
  await q.key('s', { meta: true, code: 83, codeName: 'KeyS' });
  await q.sleep(1500);
  said[id] = await q.ev(`[...document.querySelectorAll('.sx-toast, [class*="toast"]')].map((t) => t.innerText).join(' ').match(/Saved in this browser\\. Export to get a file\\./)?.[0] || document.querySelector('.sx-toasts')?.innerText || ''`);
  errors.push(...q.errors);
  await b.send('Target.closeTarget', { targetId: (await b.send('Target.getTargetInfo', {}, q.sessionId)).targetInfo.targetId });
}
ok('⌘S says the same sentence in all six editors', Object.values(said).every((t) => t === 'Saved in this browser. Export to get a file.'), JSON.stringify(said));

/* ---------- phone */
for (const theme of ['light', 'dark']) {
  p = await b.page({ width: 390, height: 844, mobile: true, theme });
  await p.go(base + '#/', 1500);
  const fh = await p.ev(`Math.round(document.querySelector('.footer').getBoundingClientRect().height)`);
  ok(`phone ${theme}: the footer is short (was 587 px)`, fh < 260, `${fh}px`);
  await p.ev('scrollTo({ top: document.body.scrollHeight, behavior: "instant" })'); await shot(p, `footer-390-${theme}`);

  await p.go(base + '#/search/zzzqq', 1200);
  const none = await p.ev(`(() => { const e = document.querySelector('#sx-empty'); return { chips: [...e.querySelectorAll('.sx-chip--tool')].map((a) => a.textContent), text: e.innerText, sx: document.documentElement.scrollWidth }; })()`);
  ok(`phone ${theme}: no match offers popular tools, clear and all tools`, none.chips.length === 4 && /Clear search/.test(none.text) && /All \d+ tools/.test(none.text) && none.sx <= 390, JSON.stringify(none.chips));
  await shot(p, `nomatch-390-${theme}`);
  await click(p, '.sx-empty__acts button');
  ok(`phone ${theme}: Clear search empties the field and focuses it`, await p.ev(`document.querySelector('#sx-filter').value === '' && document.activeElement.id === 'sx-filter'`));
  await p.go(base + '#/search/comprss%20pdff', 1200);
  await p.go(base + '#/search/watermrk%20zzz%20qqq', 1200);
  await p.go(base + '#/search/pixelzz%20xx', 1200);
  const near = await p.ev(`window.OXI_FORMATS.nearest('pixelatr').tools.map((t) => t.id)`);
  ok(`phone ${theme}: a garbled word finds the closest tool`, near.includes('image-pixelate'), JSON.stringify(near));

  await p.go(base + '#/', 1200);
  await click(p, '#nav-search');
  await p.type('zzzqq'); await p.sleep(300);
  const pal = await p.ev(`(() => ({ tools: document.querySelectorAll('.sx-pal__item--tool').length, labels: [...document.querySelectorAll('.sx-pal__item--action')].map((x) => x.textContent) }))()`);
  ok(`phone ${theme}: the palette offers tools, clear and all tools`, pal.tools === 4 && pal.labels.some((l) => /Clear search/.test(l)) && pal.labels.some((l) => /Browse all/.test(l)), JSON.stringify(pal));
  await shot(p, `pal-nomatch-390-${theme}`);
  const clear = await p.ev(`[...document.querySelectorAll('.sx-pal__item--action')].find((x) => /Clear search/.test(x.textContent)).id`);
  await click(p, '#' + clear);
  ok(`phone ${theme}: palette Clear search keeps the palette open, empty`, await p.ev(`document.querySelector('.sx-pal').open && document.querySelector('.sx-pal__in').value === ''`));

  // iPhone Safari has no install event: the button gives the two taps.
  await b.send('Network.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' }, p.sessionId);
  await reload(p, base + '#/', 1200);
  await p.ev(`localStorage.removeItem('oxi-install')`);
  await reload(p, base + '#/', 1200);
  // Safari never sends beforeinstallprompt: drop the one this Chrome may have sent.
  await p.ev(`window.OXI_INSTALL_EVENT = null; window.dispatchEvent(new Event('oxi-install'))`);
  const before = await p.ev(offer);
  await click(p, '#sx-install-btn');
  const after = await p.ev(offer);
  ok(`phone ${theme}: iOS Safari gets "Share, then Add to Home Screen"`, before.shown && !before.help && after.help && /Share, then Add to Home Screen/.test(await p.ev(`document.querySelector('#sx-install-help').innerText`)) && (await p.overflow()).sw <= 390, JSON.stringify({ before, after }));
  await shot(p, `install-ios-390-${theme}`);
  errors.push(...p.errors);
}

ok('no console errors', errors.length === 0, JSON.stringify(errors.slice(0, 5)));
b.close();
console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
