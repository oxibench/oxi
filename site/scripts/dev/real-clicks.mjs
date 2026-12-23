// Presses every visible button with a real mouse press (not element.click(), which some handlers skip) on the home page,
// the lists, a tool page and in all six editors, and looks at what opens: an element with the browser's default look, an
// icon drawn far too big, or a panel past the edge of the window is a failure. An unstyled theme menu once shipped
// because every suite used scripted clicks.
//   BASE=http://localhost:8101/ node site/scripts/dev/real-clicks.mjs [home tools pdf doc ...]    SHOTS=dir saves failures
import { launch } from './shell-cdp.mjs';

const base = (process.env.BASE || `http://localhost:${process.env.PORT || 8101}/`) + '?mode=simple';
const PAGES = { home: '#/', tools: '#/tools', tool: '#/t/image-resize' };
for (const e of ['pdf', 'doc', 'sheet', 'image', 'audio', 'video']) PAGES[e] = `#/t/${e}-editor`;
const only = process.argv.slice(2);
const names = Object.keys(PAGES).filter((n) => !only.length || only.includes(n));
let fails = 0, passes = 0;
const ok = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? `  ${extra}` : ''}`); if (cond) passes++; else fails++; };

const LOOK = `(() => {
  const out = [], W = innerWidth, name = (e) => (e.id ? '#' + e.id : '') + '.' + String(e.className.baseVal ?? e.className).trim().split(/\\s+/).join('.') + ' "' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 24) + '"';
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); };
  for (const e of document.querySelectorAll('button')) if (seen(e)) {
    const s = getComputedStyle(e);
    if (s.borderTopStyle === 'outset' || (s.backgroundColor === 'rgb(239, 239, 239)' && s.borderTopLeftRadius === '0px') || (s.backgroundColor === 'rgb(107, 107, 107)' && s.borderTopLeftRadius === '0px')) out.push('default look: ' + name(e));
  }
  for (const e of document.querySelectorAll('svg')) if (e.querySelector(':scope > use') && seen(e) && e.getBoundingClientRect().width > 80) out.push('icon ' + Math.round(e.getBoundingClientRect().width) + ' px in ' + name(e.parentElement));
  for (const e of document.querySelectorAll('[role=menu],[role=dialog],[role=listbox],dialog[open]')) if (seen(e) && !e.style.transform) { /* mid-zoom */ const r = e.getBoundingClientRect(); if (r.left < -1 || r.right > W + 1) out.push('past the edge: ' + name(e)); }
  if (document.documentElement.scrollWidth > W + 1) out.push('page scrolls sideways');
  return [...new Set(out)];
})()`;
const LIST = `(() => { let i = 0; const at = [];
  for (const e of document.querySelectorAll('button:not(:disabled), summary, [role=button]')) {
    const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.top > innerHeight) continue;
    const t = (e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
    if (/record|microphone|fullscreen|full screen|^(image|video|audio|text) clip|^transition /i.test(t) || e.closest('.sx-side')) continue; // asks the system for something, or a timeline clip; the closed drawer's links are off screen
    at.push(t + '|' + String(e.className).slice(0, 40)); } return at; })()`;

const CSS_OFF = process.env.BREAK; // BREAK=sx-menu removes the rules of that class, to prove the check notices
async function run(name, mobile) {
  const b = await launch(); // its own profile: pages that share one clear each other's storage
  try { await press(b, name, mobile); } finally { b.close(); }
}
async function press(b, name, mobile) {
  const p = await b.page(mobile ? { width: 390, height: 844, mobile: true, theme: 'light' } : { width: 1440, height: 900, theme: 'dark' });
  const tag = `${name} ${mobile ? 390 : 1440}`, bad = [];
  await b.send('Page.setInterceptFileChooserDialog', { enabled: true }, p.sessionId);
  const load = async () => {
    await p.go('about:blank', 100);
    await b.send('Storage.clearDataForOrigin', { origin: new URL(base).origin, storageTypes: 'local_storage,indexeddb' }, p.sessionId).catch(() => {}); // no remembered panels or sessions
    await p.go(base + PAGES[name], 1200);
    if (/editor/.test(PAGES[name])) {
      for (let i = 0; i < 60 && !(await p.ev(`!!document.querySelector('.sx-editor-mount') && !document.querySelector('.sx-edskel, .ed-video-boot')`)); i++) await p.sleep(150);
      for (let i = 0; i < 60 && !(await p.ev(`[...document.querySelectorAll('.sx-editor-mount button')].some((x) => /sample/i.test(x.textContent) && x.offsetParent)`)); i++) await p.sleep(150);
      await p.ev(`(() => { const s = [...document.querySelectorAll('.sx-editor-mount button')].find((x) => /sample/i.test(x.textContent) && x.offsetParent); if (s) s.click(); })()`);
      const n = () => p.ev(`document.querySelectorAll('.sx-editor-mount button:not(:disabled)').length`);
      const n0 = await n(); // the toolbar wakes up when the sample is open
      for (let i = 0, last = -1, same = 0; i < 80 && same < 4; i++) { await p.sleep(200); const m = await n(); same = m === last && (m > n0 || i > 30) ? same + 1 : 0; last = m; }
    }
  };
  await load();
  if (CSS_OFF) await p.ev(`for (const f of document.styleSheets) for (let i = f.cssRules.length - 1; i >= 0; i--) if (f.cssRules[i].cssText.includes('${CSS_OFF}')) f.deleteRule(i)`);
  bad.push(...(await p.ev(LOOK)).map((x) => `at rest: ${x}`));
  const list = [...new Set(await p.ev(LIST))];
  let pressed = 0, reloads = 0;
  const missed = [];
  for (const key of list) {
    const find = () => p.ev(`(() => { for (const e of document.querySelectorAll('button:not(:disabled), summary, [role=button]')) { const t = (e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 40);
      if (t + '|' + String(e.className).slice(0, 40) !== ${JSON.stringify(key)} || !e.offsetParent) continue; e.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' }); const r = e.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; const top = document.elementFromPoint(x, y); if (top && (e.contains(top) || top.contains(e))) return { x, y }; } return null; })()`);
    let c = await find();
    if (!c && reloads < 5) { reloads++; await load(); c = await find(); } // something opened earlier covers it or replaced it
    if (!c && process.env.SHOTS && !missed.length) await p.shot(`${process.env.SHOTS}/missed-${name}-${mobile ? 390 : 1440}.png`, false);
    if (!c) { missed.push(key.split('|')[0]); continue; }
    for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, ...c, button: 'left', clickCount: 1 }, p.sessionId);
    pressed++;
    await p.sleep(200);
    const look = await p.ev(LOOK).catch((e) => [`the page stopped answering: ${e.message}`]);
    if (look.length) { bad.push(`${key.split('|')[0]} → ${look.slice(0, 3).join('; ')}`); if (process.env.SHOTS) await p.shot(`${process.env.SHOTS}/clicks-${name}-${mobile ? 390 : 1440}-${bad.length}.png`, false); }
    if (!(await p.ev(`(location.hash || '#/') === ${JSON.stringify(PAGES[name])}`))) await load();
    else { await p.key('Escape', { code: 27 }); await p.sleep(120); await p.ev(`document.querySelector('.ed-fr-dlg [data-id=stay]')?.click()`); // Esc with nothing open leaves, and an editor asks first
      if (!(await p.ev(`(location.hash || '#/') === ${JSON.stringify(PAGES[name])}`))) await load(); }
  }
  ok(`${tag}: ${pressed} of ${list.length} buttons pressed, everything that opens is styled and on screen`, pressed >= list.length * 0.7 && !bad.length, (missed.length ? `not reached: ${missed.join(', ')} ` : '') + [...new Set(bad)].slice(0, 8).join(' | '));
  const errs = [...new Set(p.errors)].filter((e) => !/ERR_FILE_NOT_FOUND blob:/.test(e)); // a page thrown away mid-load
  ok(`${tag}: no errors`, !errs.length, errs.slice(0, 4).join(' | ').slice(0, 500));
}
const jobs = names.flatMap((n) => [[n, false], [n, true]]);
await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = jobs.shift());) await run(...j).catch((e) => ok(`${j[0]} ${j[1] ? 390 : 1440}: finished`, false, e.message)); }));
console.log(`${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
