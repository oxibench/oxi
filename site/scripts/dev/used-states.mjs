#!/usr/bin/env node
// Faults that only show once an editor has been used: scrolled, zoomed, at the end, with long names, with many items or
// in a small window. Each one was found by using the editors in Firefox on 2026-12-22; every check fails without its fix.
//   BASE=http://localhost:8350/ node site/scripts/dev/used-states.mjs [sheet pdf doc image audio video tools]      SHOTS=dir saves images
import { launch } from './shell-cdp.mjs';

const base = process.env.BASE || `http://localhost:${process.env.PORT || 8350}/`;
const only = process.argv.slice(2);
let fails = 0, n = 0;
const ok = (name, cond, info = '') => { n++; if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${info ? ` — ${info}` : ''}`); };
const b = await launch();

/** A page with the editor open on its sample, plus real mouse input. */
async function editor(id, { width = 1880, height = 975, theme = 'light', mobile = false, ready } = {}) {
  const p = await b.page({ width, height, theme, mobile });
  p.waitFor = async (expr, ms = 30000) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await p.sleep(150)) if (await p.ev(expr)) return; throw new Error(`timeout: ${expr.slice(0, 90)}`); };
  const mouse = (type, x, y, o = {}) => b.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...o }, p.sessionId);
  /** Click the middle of the first element matching the selector (or the point [x, y]). */
  p.click = async (at, o = {}) => {
    const [x, y] = Array.isArray(at) ? at : await p.ev(`(() => { const r = [...document.querySelectorAll(${JSON.stringify(at)})].find((e) => e.getBoundingClientRect().width).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    await mouse('mouseMoved', x, y, { button: 'none' });
    await mouse('mousePressed', x, y, { buttons: 1, ...o }); await mouse('mouseReleased', x, y, o);
    await p.sleep(250);
  };
  p.wheel = async (x, y, deltaX, deltaY, modifiers = 0) => { await mouse('mouseWheel', x, y, { deltaX, deltaY, modifiers, button: 'none' }); await p.sleep(300); };
  p.snap = async (name) => { if (process.env.SHOTS) await p.shot(`${process.env.SHOTS}/${name}.png`, false); };
  await p.go(`${base}?mode=simple#/t/${id}-editor`, 1500);
  await p.waitFor(`[...document.querySelectorAll('.sx-editor-mount button')].some((e) => /sample/i.test(e.textContent) && !e.disabled)`);
  await p.ev(`[...document.querySelectorAll('.sx-editor-mount button')].find((e) => /sample/i.test(e.textContent)).click()`);
  await p.waitFor(ready, 60000);
  await p.sleep(800);
  return p;
}

/** Names in an open menu that end in "…" because they do not fit. */
const cutNames = `[...document.querySelectorAll('[role=menu] [role^=menuitem]')].flatMap((m) => [m, ...m.querySelectorAll('span')]).filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow === 'ellipsis').map((e) => e.textContent)`;
const byText = (scope, text) => `[...document.querySelectorAll('${scope} button')].find((e) => e.getBoundingClientRect().width && (e.getAttribute('aria-label') || e.textContent).trim().startsWith(${JSON.stringify(text)}))`;

const suites = {
  async sheet() {
    const p = await editor('sheet', { width: 1024, height: 700, ready: `document.querySelectorAll('.ed-sheet-tab').length >= 2` });
    await p.click('.ed-sheet .ed-fr-tmore');
    const items = await p.ev(`document.querySelectorAll('[role=menu] [role^=menuitem]').length`), cut = await p.ev(cutNames);
    ok('sheet: no name in the toolbar More menu is cut off', items > 5 && !cut.length, `${items} items ${JSON.stringify(cut)}`);
    await p.key('Escape', { code: 27 }); await p.sleep(300);

    await p.ev(`${byText('.ed-sheet-bar', 'Sort…')}.click()`); await p.sleep(400);
    // a select shows its whole choice only when it is as wide as it would be on its own
    const order = await p.ev(`(() => { const s = document.querySelectorAll('.ed-sheet-sortkey select')[1], c = s.cloneNode(true); c.style.cssText = 'position:absolute;width:auto;visibility:hidden'; s.parentElement.append(c); const need = c.getBoundingClientRect().width; c.remove(); return { has: s.getBoundingClientRect().width, need }; })()`);
    ok('sheet: the sort order choice is not cut off', order.has >= order.need - 1, JSON.stringify(order));
    await p.key('Escape', { code: 27 }); await p.sleep(300);

    await p.click('.ed-fr [aria-label^="Keyboard shortcuts"]');
    const out = await p.ev(`(() => { const body = document.querySelector('.ed-sheet-dlg-body').getBoundingClientRect(); return [...document.querySelectorAll('.ed-sheet-keys kbd')].filter((k) => k.getBoundingClientRect().right > body.right + 1).map((k) => k.textContent); })()`);
    const keys = await p.ev(`document.querySelectorAll('.ed-sheet-keys kbd').length`);
    ok('sheet: every key in the shortcuts list is inside the dialog', keys > 20 && !out.length, `${keys} keys, outside ${JSON.stringify(out)}`);
    const over = await p.ev(`[...document.querySelectorAll('.ed-sheet-keys kbd')].filter((k) => k.scrollHeight > k.clientHeight + 1).map((k) => k.textContent)`);
    ok('sheet: no words run out of their key box', !over.length, JSON.stringify(over));
    await p.snap('sheet-keys');
    // the default range is the label column and the figures beside it, not every column of the table
    await p.setSize(1880, 975, false); await p.sleep(600);
    await p.key('Escape', { code: 27 }); await p.sleep(300);
    await p.ev(`${byText('.ed-sheet', 'Insert a chart')}.click()`); await p.sleep(600);
    const range = await p.ev(`document.querySelector('[aria-label="Data range"]')?.value`);
    ok('sheet: a new chart starts from labels and one kind of figure', range === 'C1:D25', String(range));
    await p.key('Escape', { code: 27 }); await p.sleep(300);
    ok('sheet: no console errors', !p.errors.length, p.errors.join(' | ').slice(0, 300));
  },

  async pdf() {
    const p = await editor('pdf', { width: 1120, height: 700, ready: `!!document.querySelector('.ed-pdf [aria-label^="Insert pages here"]')` });
    // enough pages for a three-figure match count and a three-figure page count
    for (let i = 0; i < 5; i++) { await p.key('a', { code: 65, meta: true }); await p.ev(`${byText('.ed-pdf', 'Duplicate')}.click()`); await p.sleep(700); }
    await p.ev(`(() => { const n = document.querySelector('.ed-pdf-name'); n.value = 'Quarterly financial report and appendices for the board meeting, final signed version'; n.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await p.sleep(600);
    const meta = await p.ev(`(() => { const m = document.querySelector('.ed-pdf .ed-fr-meta'); return { text: m.textContent, scroll: m.scrollWidth, width: m.clientWidth }; })()`);
    ok('pdf: a long file name does not cut off the page count', /pages/.test(meta.text) && meta.width > 0 && meta.scroll <= meta.width + 1, JSON.stringify(meta));

    await p.ev(`${byText('.ed-pdf', 'Split')}.click()`); await p.sleep(500);
    const gaps = await p.ev(`(() => { const box = document.querySelector('.ed-pdf-dlg-body > div:not([class])'); if (!box) return []; const r = [...box.children].map((e) => e.getBoundingClientRect()).filter((q) => q.height); return r.slice(1).map((q, i) => Math.round(q.top - r[i].bottom)); })()`);
    ok('pdf: the split dialog has space between its fields', gaps.length > 0 && gaps.every((g) => g >= 8), JSON.stringify(gaps));
    const idle = await p.ev(`[...document.querySelectorAll('.ed-pdf-dlg-body input')].filter((e) => e.getBoundingClientRect().width).map((e) => e.getAttribute('aria-label'))`);
    ok('pdf: the split dialog shows only the field of the chosen way', idle.length === 1, JSON.stringify(idle));
    await p.key('Escape', { code: 27 }); await p.sleep(400);

    await p.ev(`${byText('.ed-pdf', 'Find')}.click()`); await p.sleep(500);
    await p.type('e'); await p.waitFor(`/of \\d|\\d+ match/.test(document.querySelector('.ed-pdf-find-count')?.textContent || '')`); await p.sleep(2500);
    const count = await p.ev(`(() => { const c = document.querySelector('.ed-pdf-find-count'); return { text: c.textContent, scroll: c.scrollWidth, width: c.clientWidth }; })()`);
    ok('pdf: the find bar shows the whole match count', count.scroll <= count.width + 1 && /\d{3}/.test(count.text), JSON.stringify(count));
    await p.snap('pdf-find');
    await p.key('Escape', { code: 27 }); await p.sleep(400);
    await p.click('.ed-pdf-name'); await p.click([600, 450]); await p.sleep(300);
    const nm = await p.ev(`(() => { const n = document.querySelector('.ed-pdf-name'); return { focused: document.activeElement === n, scroll: n.scrollLeft }; })()`);
    ok('pdf: a long name shows its start after clicking away', !nm.focused && nm.scroll === 0, JSON.stringify(nm));
    ok('pdf: no console errors', !p.errors.length, p.errors.join(' | ').slice(0, 300));
  },

  async doc() {
    const p = await editor('doc', { width: 1280, height: 700, theme: 'dark', ready: `!!document.querySelector('.ed-doc-content h1')` });
    // the text-colour swatch is the colour of black ink, so only its edge shows it on the dark toolbar
    const edge = await p.ev(`getComputedStyle(document.querySelector('.ed-doc-tb--swatch .ed-doc-swbar')).boxShadow`);
    ok('doc: the text colour swatch has a visible edge in the dark theme', !/rgba\(0, 0, 0/.test(edge) && edge !== 'none', edge);

    await p.ev(`${byText('.ed-doc', 'List style')}.click()`); await p.sleep(400);
    // Firefox's wider dots broke "Hollow dots" over two lines; Chrome fits it, so ask for the rule that stops the break
    const wrap = await p.ev(`[...document.querySelectorAll('.ed-doc-listgrid .ed-doc-menuitem')].map((e) => getComputedStyle(e).whiteSpace)`);
    ok('doc: list style names do not wrap', wrap.length > 6 && wrap.every((w) => w === 'nowrap'), JSON.stringify([...new Set(wrap)]));
    await p.key('Escape', { code: 27 }); await p.sleep(300);

    await p.ev(`${byText('.ed-doc', 'Set a word goal')}.click()`); await p.sleep(300);
    await p.type('500'); await p.key('Enter', { code: 13, text: '\r' }); await p.sleep(600);
    // the progress bar was painted with a colour that does not exist, so it was blank
    const bar = await p.ev(`(() => { const all = [...document.querySelectorAll('.ed-doc-goal *')].map((e) => ({ bg: getComputedStyle(e).backgroundColor, w: e.getBoundingClientRect().width, h: e.getBoundingClientRect().height })).filter((e) => e.h > 0 && e.h <= 8 && e.w > 0); return all.map((e) => e.bg); })()`);
    ok('doc: the word goal bar is drawn', bar.length >= 2 && bar.every((c) => c !== 'rgba(0, 0, 0, 0)'), JSON.stringify(bar));
    await p.snap('doc-goal');

    await p.setSize(390, 844, false); await p.sleep(900);
    await p.ev(`[...document.querySelectorAll('.ed-doc .ed-fr-tmore, .ed-doc [data-fr-more]')].filter((e) => e.getBoundingClientRect().width && !e.closest('.ed-fr-slot')).pop().click()`); await p.sleep(400);
    const items = await p.ev(`document.querySelectorAll('[role=menu] [role^=menuitem]').length`);
    const long = await p.ev(`[...document.querySelectorAll('[role=menu] [role^=menuitem]')].map((e) => e.textContent).filter((t) => t.length > 34)`);
    ok('doc: the toolbar More menu uses short names', items > 10 && !long.length, `${items} items ${JSON.stringify(long)}`);
    await p.setSize(1880, 975, false); await p.sleep(800);
    await p.ev(`document.querySelector('[data-cmd=pagesetup]').click()`); await p.sleep(600);
    const margins = await p.ev(`[...document.querySelectorAll('.ed-doc-psmf input')].map((e) => e.clientWidth)`);
    ok('doc: the page margin fields are wide enough to show their numbers', margins.length === 4 && margins.every((w) => w >= 50), JSON.stringify(margins));
    await p.key('Escape', { code: 27 }); await p.sleep(300);
    ok('doc: no console errors', !p.errors.length, p.errors.join(' | ').slice(0, 300));
  },

  async image() {
    const p = await editor('image', { width: 1280, height: 700, ready: `!!document.querySelector('.ed-fr-export') && /2400/.test(document.querySelector('.ed-fr-meta').textContent)` });
    // how much of the stage's canvas is painted with something other than its own dotted background
    const picture = `(() => { const c = [...document.querySelectorAll('.ed-image canvas')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4 * 97) if (d[i + 3] > 250 && d[i + 2] - d[i] !== 0 && d[i] < 215) n++; return n; })()`;
    for (let i = 0; i < 8; i++) await p.ev(`${byText('.ed-fr', 'Zoom in')}.click()`);
    await p.sleep(500);
    for (let i = 0; i < 6; i++) await p.wheel(500, 400, 90000, 90000);
    const far = await p.ev(picture);
    ok('image: scrolling while zoomed in cannot lose the picture', far > 5, `${far} picture samples`);
    await p.setSize(390, 844, false); await p.sleep(900);
    const small = await p.ev(picture);
    ok('image: a zoomed picture stays on screen when the window shrinks', small > 5, `${small} picture samples`);
    await p.setSize(1280, 700, false); await p.sleep(900);

    await p.key('t', { code: 84, text: 't' }); await p.click([500, 350]); await p.sleep(300); await p.type('Headline'); await p.key('Escape', { code: 27 }); await p.sleep(300);
    for (let i = 0; i < 3; i++) { await p.key('j', { code: 74, meta: true }); await p.sleep(250); }
    await p.ev(`${byText('.ed-image', 'Layers')}.click()`); await p.sleep(600);
    const names = await p.ev(`[...document.querySelectorAll('.ed-image-lname')].map((e) => e.textContent)`);
    ok('image: every copy of a layer gets its own name', names.length >= 5 && new Set(names).size === names.length && !names.some((x) => /copy copy/.test(x)), JSON.stringify(names));
    const rows = await p.ev(`new Set([...document.querySelectorAll('.ed-image-layerbar .ed-image-ib')].filter((e) => e.getBoundingClientRect().width).map((e) => Math.round(e.getBoundingClientRect().top))).size`);
    ok('image: the layer buttons fit on one line', rows === 1, `${rows} lines`);

    await p.click('.ed-fr-export'); await p.sleep(1200);
    const cut = await p.ev(`[...document.querySelectorAll('.ed-image-exppre small')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)`);
    const n = await p.ev(`document.querySelectorAll('.ed-image-exppre small').length`);
    ok('image: no export preset text is cut off', n > 5 && !cut.length, `${n} lines ${JSON.stringify(cut)}`);
    await p.snap('image-export');
    await p.key('Escape', { code: 27 }); await p.sleep(400);
    await p.setSize(390, 844, false); await p.sleep(900);
    await p.click('.ed-image [data-fr-slot=more] button, .ed-image [data-fr-slot=more]');
    const news = await p.ev(`[...document.querySelectorAll('[role=menu] [role^=menuitem]')].map((e) => e.textContent.trim()).filter((t) => /^New/.test(t))`);
    const head = await p.ev(`[...document.querySelectorAll('.ed-image .ed-fr button')].filter((e) => e.getBoundingClientRect().width && !e.closest('[role=menu]') && /^New( image)?$/.test(e.getAttribute('aria-label') || e.textContent.trim())).length`);
    ok('image: New image is offered once, apart from New blank canvas', head + news.filter((t) => t === 'New image').length === 1 && news.includes('New blank canvas…'), JSON.stringify({ head, news }));
    await p.ev(`[...document.querySelectorAll('[role=menu] [role^=menuitem]')].find((e) => /blank canvas/.test(e.textContent)).click()`); await p.sleep(600);
    const presets = await p.ev(`[...document.querySelectorAll('.ed-image-preset b')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)`);
    ok('image: no canvas preset name is cut off', !presets.length && await p.ev(`document.querySelectorAll('.ed-image-preset').length > 3`), JSON.stringify(presets));
    await p.key('Escape', { code: 27 }); await p.sleep(300);
    ok('image: no console errors', !p.errors.length, p.errors.join(' | ').slice(0, 300));
  },

  async audio() {
    const p = await editor('audio', { ready: `document.querySelectorAll('.ed-audio-head').length >= 2` });
    for (let i = 0; i < 4; i++) await p.wheel(700, 300, 4000, 0);
    const pan = await p.ev(`(() => { const t = document.querySelector('.ed-audio-hbar > *'), bar = t.parentElement.getBoundingClientRect(), r = t.getBoundingClientRect(); return { left: (r.x - bar.x) / bar.width, width: r.width / bar.width }; })()`);
    // 16 s of audio, scrolled as far right as it goes: the end is a quarter of the way across, so the view starts before it
    ok('audio: scrolling right stops while the end of the project is still on screen', pan.left > 0 && pan.left + pan.width > 0.98 && pan.width > 0.5, JSON.stringify(pan));
    await p.snap('audio-panned');
    await p.ev(`document.querySelector('.ed-audio [data-id=fit], .ed-audio [aria-label="Fit project in view"]').click()`);
    await p.sleep(900);

    // The fade-out dot of a selected clip stays inside the clip: nothing dark just past its right edge.
    await p.click([700, 200]);
    const past = await p.ev(`(() => { const cv = document.querySelector('.ed-audio-row canvas, .ed-audio-lanes canvas'); const g = cv.getContext('2d'), k = cv.width / cv.clientWidth; const row = g.getImageData(0, 0, cv.width, cv.height).data;
      const px = (x, y) => { const i = (Math.round(y * k) * cv.width + Math.round(x * k)) * 4; return row[i] + row[i + 1] + row[i + 2] + (255 - row[i + 3]) * 3; };
      let end = 0; for (let x = cv.clientWidth - 2; x > 0; x--) { const i = (Math.round(60 * k) * cv.width + Math.round(x * k)) * 4; if (row[i] > 120 && row[i + 2] < 90 && row[i + 3] > 200) { end = x; break; } }
      let dark = 0; for (let x = end + 2; x < end + 6; x++) for (let y = 17; y < 26; y++) if (px(x, y) < 250) dark++; return { end, dark }; })()`);
    ok('audio: the fade dot does not hang past the end of its clip', past.end > 0 && past.dark === 0, JSON.stringify(past));

    const name = await p.ev(`(() => { const r = [...document.querySelectorAll('.ed-audio-head *')].find((e) => e.textContent === 'Chords' && !e.children.length).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    await p.click(name); await p.click(name, { clickCount: 2 });
    await p.waitFor(`!!document.querySelector('.ed-audio-dlg[open] input')`);
    await p.type('Interview with a very long guest name and title'); await p.key('Enter', { code: 13, text: '\r' }); await p.sleep(400);
    await p.click('[data-id=mixer]'); await p.sleep(600);
    const spill = await p.ev(`[...document.querySelectorAll('.ed-audio-strip')].map((s) => { const r = s.getBoundingClientRect(); return Math.round(Math.max(0, ...[...s.querySelectorAll('*')].map((e) => { const q = e.getBoundingClientRect(); return q.width ? Math.max(r.left - q.left, q.right - r.right) : 0; }))); })`);
    ok('audio: a long track name stays inside its mixer strip', spill.length >= 3 && spill.every((x) => x <= 1), JSON.stringify(spill));
    await p.snap('audio-mixer');

    await p.setSize(390, 844, false); await p.sleep(900);
    await p.click('.ed-audio [data-fr-slot=more] button, .ed-audio [data-fr-slot=more]');
    const cut = await p.ev(cutNames);
    const items = await p.ev(`document.querySelectorAll('[role=menu] [role^=menuitem]').length`);
    ok('audio: no name in the header More menu is cut off', items > 0 && !cut.length, `${items} items ${JSON.stringify(cut)}`);
    await p.snap('audio-phone-menu');
    await p.key('Escape', { code: 27 }); await p.sleep(300);
    await p.key('e', { code: 69, meta: true }); await p.sleep(700);
    const exp = await p.ev(`(() => { const b = document.querySelector('.ed-audio-exp > .ed-audio-dlg__f button:last-child'); if (!b) return null; const r = b.getBoundingClientRect(); return { bottom: Math.round(r.bottom), h: innerHeight }; })()`);
    ok('audio: the Export button is on screen on a phone', !!exp && exp.bottom <= exp.h, JSON.stringify(exp));
    await p.key('Escape', { code: 27 }); await p.sleep(300);
    ok('audio: no console errors', !p.errors.length, p.errors.join(' | ').slice(0, 300));
  },

  async video() {
    const p = await editor('video', { width: 390, height: 844, mobile: true, ready: `!!document.querySelector('.ed-video-kbd') && document.body.textContent.includes('sample-city')` });
    await p.ev(`document.querySelector('.ed-video-kbd').showModal()`); await p.sleep(300);
    const help = await p.ev(`(() => { const d = document.querySelector('.ed-video-kbd'); return { nul: [...d.childNodes].some((c) => c.textContent === 'null'), rows: d.querySelectorAll('dt').length }; })()`);
    ok('video: the gestures list has no stray "null"', !help.nul && help.rows > 3, JSON.stringify(help));
    await p.ev(`document.querySelector('.ed-video-kbd').close()`);
    await p.setSize(1280, 800, false); await p.go(`${base}?mode=simple#/t/video-editor`, 2000);
    await p.waitFor(`document.body.textContent.includes('sample-city')`); await p.sleep(800);
    await p.ev(`[...document.querySelectorAll('button')].find((e) => e.getBoundingClientRect().width && e.textContent.trim() === 'Project').click()`); await p.sleep(600);
    const segs = await p.ev(`[...document.querySelectorAll('.ed-video-seg')].filter((e) => e.getBoundingClientRect().width).map((e) => new Set([...e.children].map((c) => c.offsetTop)).size)`);
    ok('video: the Project panel choices stay on one row', segs.length > 0 && segs.every((r) => r === 1), JSON.stringify(segs));
    await p.snap('video-project');
    ok('video: no console errors', !p.errors.length, p.errors.join(' | ').slice(0, 300));
  },

  async tools() {
    const p = await b.page({ width: 1280, height: 800, theme: 'light' });
    const open = async (id) => { await p.go(`${base}?mode=simple#/t/${id}`, 1500); };
    const sample = async () => { await p.ev(`[...document.querySelectorAll('.sx-wb button, .sx-wb a')].find((e) => e.getBoundingClientRect().width && /sample/i.test(e.textContent)).click()`); await p.sleep(2500); };
    await open('pdf-info'); await sample();
    const stray = await p.ev(`(() => { const w = document.createTreeWalker(document.querySelector('.sx-wb'), NodeFilter.SHOW_TEXT); let n, c = 0; while ((n = w.nextNode())) if (n.data.trim() === 'null') c++; return { c, rows: document.querySelectorAll('.sx-wb .sx-kv').length }; })()`);
    ok('tools: the PDF report has no stray "null"', stray.c === 0 && stray.rows >= 1, JSON.stringify(stray));
    await open('json-diff'); await sample();
    ok('tools: Compare JSON waits for the second document before reporting', await p.ev(`![...document.querySelectorAll('.sx-msg--err')].some((e) => e.getBoundingClientRect().width)`));
    await p.setSize(320, 700, false); await open('json-yaml');
    const rows = await p.ev(`[...document.querySelectorAll('.sx-wb .sx-seg')].filter((e) => e.getBoundingClientRect().width).map((e) => new Set([...e.children].map((c) => c.offsetTop)).size)`);
    ok('tools: a three-way switch stays on one row at 320 px', rows.length > 0 && rows.every((r) => r === 1), JSON.stringify(rows));
    await p.setSize(390, 844, false); await open('json-diff');
    const tops = await p.ev(`[...document.querySelectorAll('.sx-split > *')].map((e) => Math.round(e.getBoundingClientRect().top))`);
    ok('tools: two text boxes stack on a phone', tops.length === 2 && tops[0] !== tops[1], JSON.stringify(tops));
    ok('tools: no console errors', !p.errors.length, p.errors.join(' | ').slice(0, 300));
  },
};

try {
  for (const [name, run] of Object.entries(suites)) if (!only.length || only.includes(name)) await run();
} catch (e) { ok('the suite ran to the end', false, e.message); }
finally { b.close(); }
console.log(`${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
