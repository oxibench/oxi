// Shell UX checks (2026-12-20 overhaul): home Studio, category grid, cards, the home file card,
// the All tools filter bar, disabled buttons and the theme preference.
// node site/scripts/dev/shell-ux.mjs   (server on BASE, default http://localhost:8101/)
import { launch } from './shell-cdp.mjs';

const base = (process.env.BASE || 'http://localhost:8101/') + '?mode=simple';
const b = await launch();
let fails = 0;
const ok = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' ' + extra : ''}`); if (!cond) fails++; };
const errors = [];
const shots = process.env.SHOTS;

/* ---------- desktop, light */
let p = await b.page({ width: 1920, height: 1080, theme: 'light' });
await p.go(base + '#/', 1500);

const studio = await p.ev(`(() => {
  const cards = [...document.querySelectorAll('#sx-studio .sx-studio__card')];
  const ids = cards.map((c) => c.dataset.tool);
  // "Open editor" links of cards that share a row sit on the same line.
  const rows = new Map();
  for (const c of cards) {
    if (c.classList.contains('is-hero')) continue;
    const top = Math.round(c.getBoundingClientRect().top);
    const go = c.querySelector('.sx-studio__go').getBoundingClientRect().top;
    if (!rows.has(top)) rows.set(top, []);
    rows.get(top).push(go);
  }
  const spread = Math.max(0, ...[...rows.values()].map((g) => Math.max(...g) - Math.min(...g)));
  const tops = [...new Set(cards.map((c) => Math.round(c.getBoundingClientRect().top)))];
  return { ids, spread, rows: tops.length };
})()`);
ok('studio lists all 7 studio tools', ['convert-any', 'image-editor', 'video-editor', 'pdf-editor', 'audio-editor', 'sheet-editor', 'doc-editor'].every((id) => studio.ids.includes(id)), JSON.stringify(studio.ids));
ok('studio "Open editor" links line up in each row', studio.spread <= 1, `spread ${studio.spread}px`);
ok('studio fills 2 even rows at 1920 px', studio.rows === 2, `${studio.rows} rows`);

const cats = await p.ev(`(() => { const a = [...document.querySelectorAll('#sx-cats .sx-cat')]; const cols = new Set(a.map((c) => Math.round(c.getBoundingClientRect().left))).size; return { n: a.length, studio: a.some((c) => c.dataset.view === 'cat:studio'), cols }; })()`);
ok('category grid skips Studio (it has its own section)', !cats.studio && cats.n === 12, JSON.stringify(cats));
ok('category grid has no orphan row', cats.n % cats.cols === 0, JSON.stringify(cats));

const glyphs = await p.ev(`(() => {
  const g = (id) => window.OXI_SHELL.toolIcon(window.OXI_SHELL.byId.get(id), 'sm').innerHTML;
  return { sheet: g('sheet-editor'), doc: g('doc-editor'), cat: window.OXI_SHELL.iconBox(window.OXI_SHELL.catById.get('studio').icon, 'c-studio', 'sm').innerHTML };
})()`);
ok('spreadsheet and document editors have their own glyphs', glyphs.sheet !== glyphs.doc && glyphs.sheet !== glyphs.cat && glyphs.doc !== glyphs.cat);

ok('home Popular has no "New" badges', !(await p.ev('!!document.querySelector("#sx-popular .sx-badge")')));
await p.go(base + '#/tools', 1200);
const badge = await p.ev(`(() => {
  const card = [...document.querySelectorAll('.sx-card__main')].find((a) => a.querySelector('.sx-badge'));
  if (!card) return null;
  // The first line of the name (a Range over its text, so it works whatever wraps it).
  const t = card.querySelector('.sx-card__t');
  const walker = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
  const txt = walker.nextNode();
  const rg = document.createRange(); rg.selectNodeContents(txt);
  const n = rg.getClientRects()[0];
  const bd = card.querySelector('.sx-badge').getBoundingClientRect();
  return { dy: Math.round(Math.abs(bd.top - n.top)), right: bd.left >= n.right - 1 };
})()`);
ok('"New" badge sits beside the first line of the name', badge && badge.dy <= 4 && badge.right, JSON.stringify(badge));

await p.go(base + '#/', 1200);

// Disabled primary button: neutral, not a faded accent.
const dis = await p.ev(`(() => {
  const b = document.createElement('button'); b.className = 'btn btn--primary'; b.disabled = true; b.textContent = 'Copy';
  document.querySelector('#sx-home').append(b);
  const cs = getComputedStyle(b); const on = document.createElement('button'); on.className = 'btn btn--primary'; document.querySelector('#sx-home').append(on);
  const r = { bg: cs.backgroundColor, accent: getComputedStyle(on).backgroundColor, opacity: cs.opacity };
  b.remove(); on.remove(); return r;
})()`);
ok('disabled primary button is neutral grey, full opacity', dis.bg !== dis.accent && dis.opacity === '1', JSON.stringify(dis));

// Home file card: Convert to chips never repeat the format; the lossy dot has a legend; suggestions in even columns.
await p.ev(`(async () => {
  const c = document.createElement('canvas'); c.width = 64; c.height = 48; c.getContext('2d').fillRect(0, 0, 64, 48);
  const bl = await new Promise((r) => c.toBlob(r, 'image/png'));
  const dt = new DataTransfer(); dt.items.add(new File([bl], 'shot.png', { type: 'image/png' }));
  document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
})()`);
let card = null;
for (let i = 0; i < 40 && !card; i++) {
  await p.sleep(250);
  card = await p.ev(`(() => {
    const cc = [...document.querySelectorAll('#sx-result .sx-cchip:not(.sx-cchip--more)')];
    if (!cc.length) return null;
    const norm = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const same = { jpg: 'jpeg', tif: 'tiff' };
    const dup = cc.filter((c) => { const t = norm(c.querySelector('b')?.textContent); const l = norm(c.querySelector('span:not(.sx-vh)')?.textContent); return l && (l === t || same[t] === l); }).map((c) => c.textContent);
    const lossy = cc.some((c) => c.querySelector('.sx-cchip__lossy'));
    const legend = !!document.querySelector('#sx-result .sx-convert__legend');
    const acts = [...document.querySelectorAll('#sx-result .sx-actions .sx-action')].map((a) => Math.round(a.getBoundingClientRect().width));
    return { n: cc.length, dup, lossy, legend, widths: [...new Set(acts)] };
  })()`);
}
ok('file card: Convert to chips do not repeat the format', card && card.dup.length === 0, JSON.stringify(card && card.dup));
ok('file card: lossy dot has a legend', card && (!card.lossy || card.legend), JSON.stringify(card && { lossy: card.lossy, legend: card.legend }));
ok('file card: suggested tools are one width (even columns)', card && card.widths.length === 1, JSON.stringify(card && card.widths));

/* ---------- All tools filter bar */
await p.go(base + '#/tools', 1200);
const total = await p.ev('document.querySelectorAll("#sx-grid .sx-card").length');
ok('All tools shows every tool', total >= 140, String(total));
ok('filter field present and labelled', await p.ev('!!document.querySelector("#sx-filter[aria-label]")'));
ok('category chips on All tools', await p.ev('document.querySelectorAll("#sx-list-tools .sx-chip[data-cat]").length') >= 13);
await p.ev('document.querySelector("#sx-filter").focus()');
await p.type('compress');
await p.sleep(300);
const f1 = await p.ev(`({ n: document.querySelectorAll("#sx-grid .sx-card").length, sub: document.querySelector("#sx-list-sub").textContent, marks: document.querySelectorAll("#sx-grid mark").length, first: document.querySelector("#sx-grid .sx-card__main")?.dataset.tool, focus: document.activeElement?.id })`);
ok('typing narrows the grid in place', f1.n > 0 && f1.n < 12, JSON.stringify(f1));
ok('count line says how many of all', /of \d+ tools/.test(f1.sub), f1.sub);
ok('matches highlighted', f1.marks > 0);
ok('filter keeps focus while typing', f1.focus === 'sx-filter');
await p.key('Escape', { code: 27 }); await p.sleep(250);
ok('Esc clears the filter and stays on the page', (await p.ev('document.querySelectorAll("#sx-grid .sx-card").length')) === total && (await p.ev('location.hash')) === '#/tools');
await p.ev('document.querySelector("#sx-list-tools .sx-chip[data-cat=pdf]").click()'); await p.sleep(250);
const pdfOnly = await p.ev(`(() => { const ids = [...document.querySelectorAll("#sx-grid .sx-card__main")].map((a) => a.dataset.tool); return { n: ids.length, all: ids.every((id) => window.OXI_SHELL.byId.get(id).cat === "pdf") }; })()`);
ok('category chip narrows to that category', pdfOnly.all && pdfOnly.n === 16, JSON.stringify(pdfOnly));
await p.ev('document.querySelector("#sx-filter").focus()');
await p.type('zzqxv'); await p.sleep(250);
const empty = await p.ev(`({ shown: !document.querySelector("#sx-empty").hidden, clear: [...document.querySelectorAll("#sx-empty button")].some((b) => /clear filters/i.test(b.textContent)), searchAll: !!document.querySelector('#sx-empty a[href^="#/search/"]') })`);
ok('no match: empty state with Clear filters and Search all', empty.shown && empty.clear && empty.searchAll, JSON.stringify(empty));
await p.ev('[...document.querySelectorAll("#sx-empty button")].find((b) => /clear filters/i.test(b.textContent)).click()'); await p.sleep(250);
ok('Clear filters restores every tool', (await p.ev('document.querySelectorAll("#sx-grid .sx-card").length')) === total);
await p.ev('document.querySelector("#sx-filter").focus()');
await p.type('word count'); await p.sleep(250);
await p.key('Enter', { code: 13, text: '\r' }); await p.sleep(800);
ok('Enter in the filter opens the first match', (await p.ev('location.hash')).startsWith('#/t/'), await p.ev('location.hash'));
await p.ev('history.back()'); await p.sleep(800);
ok('Back returns to the narrowed list', (await p.ev('document.querySelector("#sx-filter")?.value')) === 'word count', await p.ev('document.querySelector("#sx-filter")?.value'));
// Arrow keys: from the filter into the grid and around it.
await p.ev('history.back()'); await p.sleep(200);
await p.go(base + '#/c/pdf', 1200);
await p.ev('document.querySelector("#sx-filter").focus()');
await p.key('ArrowDown', { code: 40 }); await p.sleep(150);
const focusPos = () => p.ev(`(() => { const a = document.activeElement; const cards = [...document.querySelectorAll('#sx-grid .sx-card__main')]; const r = a.getBoundingClientRect(); return { i: cards.indexOf(a), id: a.id || a.dataset.tool, top: Math.round(r.top), left: Math.round(r.left) }; })()`);
const a0 = await focusPos();
await p.key('ArrowRight', { code: 39 }); await p.sleep(150);
const a1 = await focusPos();
await p.key('ArrowDown', { code: 40 }); await p.sleep(400);
const a2 = await focusPos();
ok('↓ from the filter focuses the first card', a0.i === 0, JSON.stringify(a0));
ok('→ moves along the row', a1.i === 1 && a1.top === a0.top, JSON.stringify(a1));
ok('↓ moves to the card below', a2.i > 1 && a2.left === a1.left && a2.top > a1.top, JSON.stringify(a2));
await p.key('ArrowUp', { code: 38 }); await p.sleep(400);
await p.key('ArrowUp', { code: 38 }); await p.sleep(200);
ok('↑ from the top row returns to the filter', (await focusPos()).id === 'sx-filter');
await p.ev('document.activeElement.blur(); 1');
await p.key('?', { code: 191, text: '?', shift: true }); await p.sleep(400);
ok('the shortcuts list names the arrow keys', await p.ev('/Move between tool cards/.test(document.querySelector(".sx-shortcuts[open]")?.textContent || "")'));
await p.ev('document.querySelector(".sx-shortcuts[open]")?.close(); 1');
await p.go(base + '#/c/image', 1200);
ok('category page has the filter but no category chips', await p.ev('!!document.querySelector("#sx-filter") && !document.querySelector("#sx-list-tools .sx-chip[data-cat]")'));

/* ---------- pinned favourites in the sidebar */
await p.ev('localStorage.setItem("oxi-favs", JSON.stringify(["pdf-merge", "json-format"]))');
await p.go(base + '#/t/json-format', 400);
await p.ev('location.reload()'); await p.sleep(1500);
const pin = await p.ev(`(() => { const a = [...document.querySelectorAll('#sx-nav .sx-item--tool')]; return { ids: a.map((x) => x.dataset.tool), cur: a.find((x) => x.getAttribute('aria-current') === 'page')?.dataset.tool }; })()`);
ok('sidebar lists pinned favourites, the open one current', pin.ids.join() === 'pdf-merge,json-format' && pin.cur === 'json-format', JSON.stringify(pin));
await p.ev('document.querySelector("#sx-nav .sx-item--tool[data-tool=pdf-merge]").click()'); await p.sleep(800);
ok('a pinned tool opens in one click', (await p.ev('location.hash')) === '#/t/pdf-merge');
await p.key('f', { code: 70, text: 'f' }); await p.sleep(300);
ok('unfavouriting removes it from Pinned', !(await p.ev('!!document.querySelector("#sx-nav .sx-item--tool[data-tool=pdf-merge]")')));
await p.ev('localStorage.removeItem("oxi-favs")');

/* ---------- Recent: remove one tool, with Undo */
await p.ev('localStorage.setItem("oxi-recent", JSON.stringify(["pdf-merge", "json-format", "word-count"])); location.hash = "#/"; location.reload()'); await p.sleep(1500);
await p.go(base + '#/recent', 900);
const rmBtn = await p.ev(`(() => { const c = document.querySelector('#sx-grid .sx-card__main[data-tool=json-format]')?.closest('.sx-card'); const r = c?.querySelector('.sx-card__rm'); return r ? { label: r.getAttribute('aria-label') } : null; })()`);
ok('Recent cards have a remove button with a name', rmBtn && /Remove JSON formatter from recent/i.test(rmBtn.label), JSON.stringify(rmBtn));
await p.ev('document.querySelector("#sx-grid .sx-card__main[data-tool=json-format]")?.closest(".sx-card")?.querySelector(".sx-card__rm")?.click(); 1'); await p.sleep(500);
const afterRm = await p.ev(`({ ids: [...document.querySelectorAll('#sx-grid .sx-card__main')].map((a) => a.dataset.tool), saved: JSON.parse(localStorage.getItem('oxi-recent')), focus: document.activeElement?.closest('.sx-card')?.querySelector('.sx-card__main')?.dataset.tool || document.activeElement?.className })`);
ok('removing takes just that tool out of the list and storage', afterRm.ids.join() === 'pdf-merge,word-count' && afterRm.saved.join() === 'pdf-merge,word-count', JSON.stringify(afterRm));
ok('focus moves to the next card, not the page top', afterRm.focus === 'word-count', JSON.stringify(afterRm.focus));
await p.ev('[...document.querySelectorAll(".sx-toast button")].find((b) => /undo/i.test(b.textContent))?.click(); 1'); await p.sleep(500);
ok('Undo puts it back in its place', (await p.ev('[...document.querySelectorAll("#sx-grid .sx-card__main")].map((a) => a.dataset.tool).join()')) === 'pdf-merge,json-format,word-count');
await p.ev('localStorage.setItem("oxi-recent", "[]"); location.reload()'); await p.sleep(1300);
ok('empty Recent shows a clock, not the favourites star', await p.ev('!document.querySelector("#sx-empty:not([hidden]) .sx-empty__ico use[href=\'#i-star\']") && !!document.querySelector("#sx-empty:not([hidden]) .sx-empty__ico svg")'));
await p.go(base + '#/tools', 700);
ok('other lists have no remove button', !(await p.ev('!!document.querySelector("#sx-grid .sx-card__rm")')));
await p.ev('localStorage.removeItem("oxi-recent"); 1');

/* ---------- one page width: moving between home, a list and a tool never shifts the left edge */
const edges = {};
for (const h of ['#/', '#/tools', '#/c/pdf', '#/t/pdf-compress', '#/recent']) {
  await p.go(base + h, 900);
  edges[h] = await p.ev(`(() => { const s = [...document.querySelectorAll('.sx-page')].find((x) => x.offsetParent); return s ? Math.round(s.getBoundingClientRect().left) : null; })()`);
}
for (const w of [1920, 1280, 1024, 768]) {
  await b.send('Emulation.setDeviceMetricsOverride', { width: w, height: 1000, deviceScaleFactor: 1, mobile: false }, p.sessionId);
  await p.go(base + '#/', 900);
  const pop = await p.ev(`(() => { const a = [...document.querySelectorAll('#sx-popular .sx-card')]; const cols = new Set(a.map((c) => Math.round(c.getBoundingClientRect().left))).size; return { n: a.length, cols }; })()`);
  ok(`home Popular has no orphan row at ${w} px`, pop.n > 0 && pop.n % pop.cols === 0, JSON.stringify(pop));
}
await b.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false }, p.sessionId);
ok('pages share one left edge at 1920 px', new Set(Object.values(edges)).size === 1, JSON.stringify(edges));

/* ---------- theme preference */
await p.ev('localStorage.removeItem("oxi-theme")');
await p.go(base + '#/', 1000);
await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, p.sessionId);
await p.sleep(400);
ok('no saved theme follows the system (dark)', (await p.ev('document.documentElement.dataset.theme')) === 'dark');
await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, p.sessionId);
await p.sleep(600);
ok('system change is followed live (light)', (await p.ev('document.documentElement.dataset.theme')) === 'light');
await p.ev('document.querySelector("#theme-toggle").click()'); await p.sleep(500);
ok('the button picks a theme and saves it', (await p.ev('document.documentElement.dataset.theme')) === 'dark' && (await p.ev('localStorage.getItem("oxi-theme")')) === 'dark');
await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, p.sessionId);
await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, p.sessionId);
await p.sleep(400);
ok('a saved choice ignores system changes', (await p.ev('document.documentElement.dataset.theme')) === 'dark');
await p.key('k', { meta: true, code: 75 }); await p.sleep(300);
await p.type('match system'); await p.sleep(300);
await p.key('Enter', { code: 13, text: '\r' }); await p.sleep(600);
ok('palette "match my system" goes back to the system theme', (await p.ev('localStorage.getItem("oxi-theme")')) === null && (await p.ev('document.documentElement.dataset.theme')) === 'light');

/* ---------- theme menu, opened with a real mouse click (a scripted click skips the menu) */
for (const [w, h, mobile] of [[1440, 900, false], [1000, 700, false], [390, 844, true]]) {
  for (const theme of ['dark', 'light']) {
    const q = await b.page({ width: w, height: h, mobile, theme });
    const tag = `theme menu ${w} ${theme}`;
    await q.go(base + '#/', 1200);
    const press = async (sel) => {
      const c = await q.ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      for (const type of ['mousePressed', 'mouseReleased']) await b.send('Input.dispatchMouseEvent', { type, ...c, button: 'left', clickCount: 1 }, q.sessionId);
      await q.sleep(450);
    };
    await press('#theme-toggle');
    if (shots) await q.shot(`${shots}/theme-menu-${w}-${theme}.png`, false);
    const m = await q.ev(`(() => { const e = document.querySelector('.theme-menu'); if (!e) return null; const r = e.getBoundingClientRect(), t = document.querySelector('#theme-toggle').getBoundingClientRect(); const it = [...e.querySelectorAll('button')].map((x) => x.getBoundingClientRect());
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { w: r.width, h: r.height, l: r.left, r: innerWidth - r.right, gap: r.top - t.bottom, stacked: it.every((x, i) => !i || x.top >= it[i - 1].bottom), icon: Math.max(...[...e.querySelectorAll('svg')].map((x) => x.getBoundingClientRect().width)), ticks: [...e.querySelectorAll('.theme-menu__on')].filter((x) => getComputedStyle(x).visibility === 'visible').length, onTop: e.contains(top), btnShift: Math.abs(t.height - document.querySelector('#theme-toggle').offsetHeight) }; })()`);
    ok(`${tag}: a small list under the button`, m && m.w <= 240 && m.h <= 170 && m.gap >= 0 && m.gap <= 12 && m.l >= 0 && m.r >= 0 && m.stacked && m.icon <= 20 && m.ticks === 1 && m.onTop, JSON.stringify(m));
    const other = theme === 'dark' ? 'light' : 'dark';
    await press(`.theme-menu [data-pref="${other}"]`);
    ok(`${tag}: choosing ${other} applies it and closes the menu`, await q.ev(`document.documentElement.dataset.theme === '${other}' && document.querySelector('.theme-menu').hidden && document.querySelector('.theme-menu').getBoundingClientRect().height === 0`));
    await q.ev(`localStorage.removeItem('oxi-theme')`);
    errors.push(...q.errors);
  }
}
errors.push(...p.errors);

/* ---------- search: verbs people use for the same job */
{
  const q = async (text) => p.ev(`OXI_FORMATS.search(${JSON.stringify(text)}).map((r) => r.tool.id)`);
  const merge = await q('merge');
  ok('search "merge" puts Merge PDFs first and also finds Images to PDF and the audio editor', merge[0] === 'pdf-merge' && merge.includes('images-to-pdf') && merge.includes('audio-editor'), merge.slice(0, 6).join());
  const stitch = await q('stitch');
  ok('search "stitch" finds the merge tools', stitch.includes('pdf-merge'), stitch.slice(0, 4).join());
  const lock = await q('lock pdf');
  ok('search "lock pdf" puts Password-protect before Unlock', lock[0] === 'pdf-protect', lock.join());
  const del = await q('delete pages');
  ok('search "delete pages" offers the PDF editor first', del[0] === 'pdf-editor', del.slice(0, 4).join());
  const crop = await q('crop');
  ok('search "crop" still starts with Crop image', crop[0] === 'image-crop', crop.slice(0, 3).join());
}

/* ---------- tablet: list grids size each row to its own tallest card */
p = await b.page({ width: 768, height: 1024, theme: 'dark' });
for (const h of ['#/search/png', '#/c/image']) {
  await p.go(base + h, 1300);
  const rows = await p.ev(`(() => {
    const rows = new Map();
    for (const c of document.querySelectorAll('#sx-grid .sx-card')) {
      const r = c.getBoundingClientRect();
      const bottom = Math.max(...[...c.querySelectorAll('.sx-card__t, .sx-card__d, .sx-card__via')].map((e) => e.getBoundingClientRect().bottom));
      const k = Math.round(r.top);
      const row = rows.get(k) || { h: r.height, content: 0 };
      row.content = Math.max(row.content, bottom - r.top);
      rows.set(k, row);
    }
    const slack = [...rows.values()].map((x) => Math.round(x.h - x.content));
    return { rows: slack.length, min: Math.min(...slack), max: Math.max(...slack) };
  })()`);
  ok(`${h} @768: no row is padded to fit a taller card elsewhere`, rows.rows > 1 && rows.max - rows.min <= 2, JSON.stringify(rows));
}
errors.push(...p.errors);

/* ---------- phone */
p = await b.page({ width: 390, height: 844, mobile: true, theme: 'dark' });
await p.go(base + '#/t/word-count', 1200);
await p.go(base + '#/t/pdf-merge', 1200);
await p.go(base + '#/', 1400);
const quick = await p.ev(`(() => { const c = document.querySelector('#sx-quick .sx-qchip'); return c ? Math.round(c.getBoundingClientRect().left) : null; })()`);
ok('phone: Jump back in starts at the 16 px gutter', quick !== null && quick >= 16, String(quick));
await p.ev('document.querySelector("#nav-search").click()'); await p.sleep(400);
const cancel = await p.ev(`(() => { const c = document.querySelector('.sx-pal[open] .sx-pal__cancel'); if (!c) return null; const r = c.getBoundingClientRect(); return { w: r.width, h: r.height, right: r.right, vw: innerWidth }; })()`);
ok('phone: full-screen palette has a visible Cancel', cancel && cancel.w > 0 && cancel.h >= 40 && cancel.right <= cancel.vw, JSON.stringify(cancel));
await p.ev('document.querySelector(".sx-pal__cancel")?.click()'); await p.sleep(400);
ok('phone: Cancel closes the palette', !(await p.ev('!!document.querySelector(".sx-pal[open]")')));
await p.go(base + '#/t/json-format', 1200);
await p.ev('(() => { const t = document.querySelector("textarea"); t.value = "{\\"a\\": 1,, }"; t.dispatchEvent(new Event("input", { bubbles: true })); })()'); await p.sleep(700);
const st = await p.ev(`(() => { const s = document.querySelector('.sx-status--err:not([hidden])'); if (!s) return null; const i = s.querySelector('.sx-status__ico').getBoundingClientRect(); const sp = s.querySelector('.sx-status__t > span'); const r = document.createRange(); r.setStart(sp.firstChild, 0); r.setEnd(sp.firstChild, 1); const t = r.getBoundingClientRect(); return { lines: Math.round(sp.getBoundingClientRect().height / t.height), ico: Math.round(i.top + i.height / 2), line: Math.round(t.top + t.height / 2) }; })()`);
ok('phone: an error icon sits on the first line of a long message', st && st.lines >= 2 && Math.abs(st.ico - st.line) <= 3, JSON.stringify(st));
await p.go(base + '#/tools', 1200);
const bar =await p.ev(`(() => { const f = document.querySelector('.sx-filter').getBoundingClientRect(); const s = [...document.querySelectorAll('.sx-filterbar select')].map((x) => x.getBoundingClientRect()); const vw = document.documentElement.clientWidth; return { fw: Math.round(f.width), vw, inside: s.every((r) => r.right <= vw - 15 && r.left >= 15), sx: document.documentElement.scrollWidth }; })()`);
ok('phone: filter full width, selects inside the gutter, no sideways scroll', bar.fw >= bar.vw - 34 && bar.inside && bar.sx <= bar.vw, JSON.stringify(bar));
errors.push(...p.errors);

ok('no console errors', errors.length === 0, JSON.stringify(errors.slice(0, 4)));
b.close();
process.exit(fails ? 1 : 0);
