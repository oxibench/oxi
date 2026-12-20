// Document editor on a phone: 390 × 844 with touch, light and dark. Layout fits, targets are 40 px,
// wording says tap, the toolbar puts what does not fit in its More menu (editors/frame.js), the panel and dialogs are bottom sheets, editing works by tapping.
// Usage: PORT=8163 node site/scripts/dev/doc-editor-phone.mjs
import { launch, reporter, H, EDITOR_URL, sleep } from './doc-editor-lib.mjs';
import { PAGE_HELPERS } from './doc-editor-helpers.mjs';

const t = reporter('doc-editor phone');
const SHOTS = process.env.SHOTS || '';

async function phone(scheme, width = 390, height = 844) {
  const b = await launch({ width, height, mobile: true, scheme });
  await b.goto(EDITOR_URL);
  await b.until(`document.querySelector('.ed-doc')`, 20000, 'mount');
  await b.ev(`indexedDB.deleteDatabase('oxibench-doc-editor'), true`);
  await b.reload();
  await b.until(`document.querySelector('.ed-doc') && ${H}`, 20000, 'mount after reset');
  await b.ev(PAGE_HELPERS);
  return b;
}
/** Visible buttons under a selector that are shorter or narrower than 40 px. */
const smallTargets = (b, sel) => b.ev(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && (r.height < 39.5 || r.width < 39.5); }).map(e => (e.getAttribute('aria-label') || e.textContent.trim()).slice(0, 30) + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height))`);
/** Tap the formatting bar's More button, then the entry whose text matches `re` (a command that did not fit). */
async function tapMore(b, re) {
  await b.tapSel('.ed-doc-bar .ed-fr-tmore');
  await b.until(`document.querySelector('.ed-fr-menu')`, 3000, 'More menu');
  const at = await b.ev(`(() => { const x = [...document.querySelectorAll('.ed-fr-menu [role^=menuitem]')].find((m) => ${re}.test(m.textContent)); if (!x) return null; x.scrollIntoView({ block: 'nearest' }); const r = x.getBoundingClientRect(); if (r.bottom > innerHeight || r.top < 0) return { off: r.top }; return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  if (!at) throw new Error(`not in the More menu: ${re}`);
  if (at.off !== undefined) throw new Error(`More menu item off screen and the menu does not scroll: ${re} at ${at.off}`);
  await b.tap(at.x, at.y);
}
const overflowX = (b) => b.ev(`Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth`);

let b;
try {
  /* ---------------------------------------------------------------- light, 390 */
  b = await phone('light');
  t.ok('touch emulation gives a coarse pointer', await b.ev(`matchMedia('(pointer: coarse)').matches`));
  t.ok('empty state says tap, not click', await b.ev(`/Tap to choose a file/.test(document.querySelector('.ed-doc-drop').textContent) && !/click/i.test(document.querySelector('.ed-doc-drop').textContent)`));
  t.ok('empty state fits the width', (await overflowX(b)) <= 0, await overflowX(b));
  if (SHOTS) await b.shot(`${SHOTS}/phone-empty.png`);
  await b.tapSel('.ed-doc-empty-actions .ed-doc-btn--ghost');
  await b.until(`${H}.state.open && T.ed().querySelector('img') && T.ed().querySelector('img').naturalWidth > 0`, 10000, 'sample by tap');
  await sleep(300);
  if (SHOTS) await b.shot(`${SHOTS}/phone-sample.png`);
  t.ok('no sideways scrolling with the sample open', (await overflowX(b)) <= 0, await overflowX(b));
  const page = await b.ev(`(() => { const p = document.querySelector('.ed-doc-page').getBoundingClientRect(); const c = getComputedStyle(T.ed()); return { left: p.left, width: p.width, pad: parseFloat(c.paddingLeft), font: parseFloat(c.fontSize) }; })()`);
  t.ok('the page is full width with a small margin and readable text', page.left <= 1 && page.width >= 388 && page.pad <= 20 && page.font >= 16, page);
  t.ok('header shows icons only for Tools, New and Export', await b.ev(`['.ed-hd-btn--back', '.ed-hd-btn--new', '.ed-hd-btn--primary'].every(s => getComputedStyle(document.querySelector(s + ' .ed-hd-lbl')).display === 'none')`));
  const headOut = await b.ev(`[...document.querySelectorAll('.ed-doc-top > *')].filter(e => getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().right > innerWidth + 0.5).map(e => e.className + ' ' + Math.round(e.getBoundingClientRect().right))`);
  t.ok('header fits in 390 px: name field, undo, redo, panel and Export shown, the rest in More', headOut.length === 0, headOut);
  t.ok('header and toolbar buttons are at least 40 px', (await smallTargets(b, '.ed-doc-top button, .ed-doc-bar button:not([hidden])')).length === 0, await smallTargets(b, '.ed-doc-top button, .ed-doc-bar button:not([hidden])'));
  const bar = await b.ev(`(() => { const e = document.querySelector('.ed-doc-bar'); const m = e.querySelector('.ed-fr-tmore'); return { scrolls: e.scrollWidth > e.clientWidth + 1, hidden: e.querySelectorAll('.is-fr-ovf[data-cmd]').length, more: !!m && !m.hidden && m.getBoundingClientRect().right <= innerWidth + 0.5 }; })()`);
  t.ok('the toolbar does not scroll sideways: what does not fit is under More', !bar.scrolls && bar.hidden > 0 && bar.more, bar);
  await b.tapSel('.ed-doc-bar .ed-fr-tmore');
  await b.until(`document.querySelector('.ed-fr-menu')`, 3000, 'More menu');
  const menu = await b.ev(`(() => { const m = document.querySelector('.ed-fr-menu'); const r = m.getBoundingClientRect(); const items = [...m.querySelectorAll('[role^=menuitem]')]; return { n: items.length, left: r.left, right: r.right, bottom: r.bottom, tall: items.every((x) => x.getBoundingClientRect().height >= 40), table: items.some((x) => /table/i.test(x.textContent)) }; })()`);
  t.ok('More lists the hidden commands, inside the screen, 40 px tall', menu.n >= bar.hidden - 1 && menu.table && menu.tall && menu.left >= 0 && menu.right <= 390.5 && menu.bottom <= 844.5, menu);
  await b.key('Escape');
  await sleep(100);
  t.ok('Esc closes More and stays in the editor', await b.ev(`!document.querySelector('.ed-fr-menu') && location.hash.includes('doc-editor')`));

  await b.ev(`(document.querySelectorAll('.sx-toast').forEach(x => x.remove()), true)`); // shell toasts sit over the toolbar on phones
  /* tap to place the caret, type */
  const p1 = await b.center('.ed-doc-content > p');
  await b.tap(p1.x, p1.y);
  await sleep(150);
  t.ok('tapping text puts the caret in the page', await b.ev(`T.ed().contains(getSelection().anchorNode) && document.activeElement === T.ed()`));
  await b.ev(`T.sel('This sample', 0, 'start')`);
  await b.insert('Hi. ');
  t.ok('typing on the phone goes into the page', /<p>Hi\. This sample/.test(await b.ev('T.html()')), (await b.ev('T.html()')).slice(0, 120));

  /* tap the toolbar with a selection */
  await b.ev(`T.sel('sample shows')`);
  await sleep(80);
  await b.tapSel('.ed-doc-tb[data-cmd="italic"]');
  await sleep(80);
  t.ok('tapping Italic formats the selection and keeps it', /<em>sample shows<\/em>/.test(await b.ev('T.html()')) && (await b.ev('T.selected()')) === 'sample shows', await b.ev('T.selected()'));
  await b.tapSel('.ed-doc-stylebtn');
  await b.until(`T.pop() && T.pop().querySelector('.ed-doc-menuitem')`, 3000, 'style menu');
  t.ok('style menu items are 44 px tall and fit the screen', await b.ev(`[...T.pop().querySelectorAll('.ed-doc-menuitem')].every(x => x.getBoundingClientRect().height >= 44) && T.pop().getBoundingClientRect().right <= innerWidth && T.pop().getBoundingClientRect().left >= 0`));
  await b.tapSel('.ed-doc-mi--h2');
  await sleep(80);
  t.ok('tapping Heading 2 in the menu works', /^<h1>Quarterly report<\/h1><h2>Hi\./.test(await b.ev('T.html()')), (await b.ev('T.html()')).slice(0, 80));
  await b.tapSel('.ed-doc-undo, .ed-doc-top button[aria-label^="Undo"]');
  await sleep(80);
  t.ok('Undo button by tap', /^<h1>Quarterly report<\/h1><p>Hi\./.test(await b.ev('T.html()')));

  /* table picker on touch */
  await b.ev(`T.caretEnd('p:last-of-type')`);
  await tapMore(b, /table/i);
  await b.until(`document.querySelector('.ed-doc-gridcell')`, 3000, 'table picker');
  const cell = await b.ev(`(() => { const r = document.querySelector('.ed-doc-gridcell').getBoundingClientRect(); const p = T.pop().getBoundingClientRect(); return { w: r.width, inside: p.left >= 0 && p.right <= innerWidth }; })()`);
  t.ok('table size cells are big enough to tap and the picker fits', cell.w >= 30 && cell.inside, cell);
  await b.tapSel('.ed-doc-gridcell[data-r="2"][data-c="2"]');
  t.ok('tapping a size inserts the table', (await b.ev(`T.ed().querySelectorAll('table').length`)) === 2);

  /* picture tools */
  await b.tapSel('.ed-doc-content img');
  await b.until(`!document.querySelector('.ed-doc-imgbar').hidden`, 3000, 'picture bar');
  const ib = await b.ev(`(() => { const r = document.querySelector('.ed-doc-imgbar').getBoundingClientRect(); return { l: r.left, r: r.right }; })()`);
  t.ok('tapping a picture shows its tools, inside the screen', ib.l >= 0 && ib.r <= 390.5, ib);
  t.ok('picture tool buttons are 40 px', (await smallTargets(b, '.ed-doc-imgbar button')).length === 0, await smallTargets(b, '.ed-doc-imgbar button'));
  if (SHOTS) await b.shot(`${SHOTS}/phone-picture.png`);
  await b.key('Escape');
  await sleep(80);

  /* side panel as a bottom sheet */
  await b.tapSel('.ed-doc-panelbtn');
  await sleep(250);
  const side = await b.ev(`(() => { const r = document.querySelector('.ed-doc-side').getBoundingClientRect(); return { l: r.left, w: r.width, bottom: r.bottom, top: r.top, scrim: getComputedStyle(document.querySelector('.ed-doc-scrim')).display }; })()`);
  t.ok('the outline opens as a bottom sheet over a scrim', side.l <= 0.5 && side.w >= 389 && Math.abs(side.bottom - 844) <= 2 && side.top > 200 && side.scrim === 'block', side);
  if (SHOTS) await b.shot(`${SHOTS}/phone-panel.png`);
  t.ok('outline items are 44 px tall', (await b.ev(`[...document.querySelectorAll('.ed-doc-oitem')].every(x => x.getBoundingClientRect().height >= 44)`)));
  await b.tapSel('.ed-doc-oitem--h3');
  await sleep(300);
  t.ok('tapping an outline item jumps there and closes the sheet', await b.ev(`!document.querySelector('.ed-doc').classList.contains('has-panel') && T.blockOfCaret() === 'H3'`));
  await b.tapSel('.ed-doc-panelbtn');
  await sleep(200);
  { const y = await b.ev(`document.querySelector('.ed-doc-side').getBoundingClientRect().top - 60`); await b.tap(200, y); }
  await sleep(200);
  t.ok('tapping the scrim closes the sheet', await b.ev(`!document.querySelector('.ed-doc').classList.contains('has-panel')`));
  await tapMore(b, /find/i);
  await sleep(250);
  t.ok('Find opens in the sheet with its box focused', await b.ev(`document.querySelector('.ed-doc').classList.contains('has-panel') && document.activeElement.matches('.ed-doc-findpane input[type=search]')`));
  t.ok('find fields are 16 px text (no zoom on focus) and 40 px tall', await b.ev(`[...document.querySelectorAll('.ed-doc-findpane .ed-doc-input')].every(i => parseFloat(getComputedStyle(i).fontSize) >= 16 && i.getBoundingClientRect().height >= 40)`));
  await b.key('Escape');
  await sleep(150);
  t.ok('Esc closes the sheet and stays in the editor', await b.ev(`!document.querySelector('.ed-doc').classList.contains('has-panel') && location.hash.includes('doc-editor')`));

  /* export dialog as a bottom sheet */
  await b.tapSel('.ed-hd-btn--primary');
  await b.until(`document.querySelector('dialog.ed-doc-dlg--export[open]')`, 3000, 'export dialog');
  await sleep(250);
  const dlg = await b.ev(`(() => { const d = document.querySelector('dialog[open]'); const r = d.getBoundingClientRect(); const cols = getComputedStyle(d.querySelector('.ed-doc-fmts')).gridTemplateColumns.split(' ').length; return { w: r.width, bottom: r.bottom, cols, scroll: d.querySelector('.ed-doc-dlg-body').scrollWidth - d.querySelector('.ed-doc-dlg-body').clientWidth }; })()`);
  t.ok('Export opens as a full-width bottom sheet, formats in two columns', dlg.w >= 389 && Math.abs(dlg.bottom - 844) <= 2 && dlg.cols === 2 && dlg.scroll <= 0, dlg);
  t.ok('Export dialog buttons are 40 px', (await smallTargets(b, 'dialog[open] .ed-doc-dlg-foot button, dialog[open] .ed-doc-fmt')).length === 0, await smallTargets(b, 'dialog[open] .ed-doc-dlg-foot button, dialog[open] .ed-doc-fmt'));
  if (SHOTS) await b.shot(`${SHOTS}/phone-export.png`);
  await b.tapSel('dialog[open] .ed-doc-fmt[data-fmt="html"]');
  await b.ev(`T.dialogButton('Export and download').click()`);
  await b.until(`document.querySelector('dialog[open] .ed-doc-done')`, 20000, 'html export on phone');
  t.ok('exporting on the phone finishes', true);
  await b.ev(`[...document.querySelectorAll('dialog[open] button')].find(x => x.textContent.trim() === 'Close').click()`);

  /* tips instead of keyboard shortcuts */
  t.ok('the header has no room for help on a phone; the panel sheet has a Tips button instead', await b.ev(`getComputedStyle(document.querySelector('.ed-doc-helpbtn')).display === 'none'`));
  await b.tapSel('.ed-doc-panelbtn');
  await sleep(250);
  await b.tapSel('.ed-doc-sidehelp');
  await b.until('T.dialog()', 3000, 'tips dialog');
  t.ok('Tips speak of tapping, not keys', await b.ev(`/^Tips/.test(T.dialog().querySelector('h2').textContent) && /tap/i.test(T.dialog().textContent) && !/⌘|Ctrl\+/.test(T.dialog().textContent)`), await b.ev(`T.dialog().textContent.slice(0, 300)`));
  await b.ev(`T.dialogButton('Done').click()`);
  await sleep(150);
  t.ok('no console errors (light)', b.errors.length === 0, b.errors);
  b.close();

  /* ---------------------------------------------------------------- dark, 390 */
  b = await phone('dark');
  await b.tapSel('.ed-doc-empty-actions .ed-doc-btn--ghost');
  await b.until(`${H}.state.open`, 10000);
  await sleep(300);
  if (SHOTS) await b.shot(`${SHOTS}/phone-dark.png`);
  const dark = await b.ev(`(() => { const pg = getComputedStyle(document.querySelector('.ed-doc-page')).backgroundColor; const ink = getComputedStyle(T.ed()).color; const top = getComputedStyle(document.querySelector('.ed-doc-top')).backgroundColor; return { pg, ink, top, theme: document.documentElement.dataset.theme || '' }; })()`);
  const lum = (c) => { const m = c.match(/\d+(\.\d+)?/g).map(Number); return (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255; };
  t.ok('dark theme: chrome is dark, the paper stays white with dark ink', lum(dark.top) < 0.3 && lum(dark.pg) > 0.95 && lum(dark.ink) < 0.2, dark);
  t.ok('dark theme: no sideways scrolling', (await overflowX(b)) <= 0);
  t.ok('no console errors (dark)', b.errors.length === 0, b.errors);
  b.close();

  /* ---------------------------------------------------------------- 320 wide */
  b = await phone('light', 320, 640);
  await b.tapSel('.ed-doc-empty-actions .ed-doc-btn--ghost');
  await b.until(`${H}.state.open`, 10000);
  await sleep(300);
  t.ok('320 px: no sideways scrolling and the header still fits', (await overflowX(b)) <= 0 && await b.ev(`[...document.querySelectorAll('.ed-doc-top > *')].filter(e => getComputedStyle(e).display !== 'none').every(e => e.getBoundingClientRect().right <= innerWidth + 0.5)`));
  if (SHOTS) await b.shot(`${SHOTS}/phone-320.png`);
  t.ok('no console errors (320)', b.errors.length === 0, b.errors);
} catch (e) {
  t.ok('suite ran to the end', false, e.stack || e.message);
  if (b && b.errors.length) console.log('page errors:', b.errors);
} finally {
  if (b) b.close();
}
t.done();
