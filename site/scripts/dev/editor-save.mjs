// Nobody loses work: the same checks in all six editors (saving lives in editors/frame.js and editors/store.js).
//   - a change shows "Saving…" at once, then "Saved on this device"
//   - closing the tab right after a change warns, and the change is there on the next visit
//   - a crashed tab comes back with everything that was saved
//   - storage that refuses a write shows "Couldn’t save", and the next good save recovers
//   - New keeps the document under Recent, and opening it from there brings it back
//
//   PORT=8133 node site/scripts/qa-all.mjs --only editor-save
//   BASE=http://localhost:8191/ node site/scripts/dev/editor-save.mjs [doc,sheet,…]
import { launch } from './shell-cdp.mjs';

const BASE = process.env.BASE || `http://localhost:${process.env.PORT || 8133}/`;
const M = `document.querySelector('.sx-editor-mount')`;
// change: one edit made with real input. count: a number that goes up with every change.
const click = (p, x, y) => ['mousePressed', 'mouseReleased'].reduce((q, type) => q.then(() => p.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })), Promise.resolve());
const centre = (p, sel, dx, dy) => p.ev(`(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [r.left + ${dx ?? 'r.width / 2'}, r.top + ${dy ?? 'r.height / 2'}]; })()`);
const EDITORS = {
  doc: { change: async (p) => { await click(p, ...(await centre(p, '.ed-doc-content h1'))); await p.type('Q'); }, count: `document.querySelector('.ed-doc-content').textContent.split('Q').length` },
  sheet: { change: async (p, n) => { await click(p, ...(await centre(p, '.ed-sheet-scroll', 120, 60))); for (let i = 0; i < n; i++) await p.key('ArrowDown', { code: 40, codeName: 'ArrowDown' }); await p.type('QQ'); await p.key('Enter', { code: 13, codeName: 'Enter' }); }, count: `${M}.oxiSheet.book.sheets.reduce((a, s) => a + s.rows.reduce((b, r) => b + (r ? r.filter((v) => /^QQ/.test(v)).length : 0), 0), 0)` },
  pdf: { change: async (p) => { await click(p, ...(await centre(p, '.ed-pdf-thumb'))); await p.key('Delete', { code: 46, codeName: 'Delete' }); }, count: `10 - document.querySelectorAll('.ed-pdf-thumb').length` },
  image: { change: async (p) => { await click(p, ...(await centre(p, '.ed-image-canvas'))); await p.key('j', { meta: true, code: 74, codeName: 'KeyJ' }); }, count: `document.querySelector('.ed-image').__oxiImageEditor.S.doc.layers.length` },
  audio: { change: async (p, n) => { await p.ev(`document.activeElement.blur()`); for (let i = 0; i < n; i++) await p.key('ArrowRight', { code: 39, codeName: 'ArrowRight' }); await p.key('m', { code: 77, codeName: 'KeyM' }); }, count: `${M}.oxiAudio.state.markers.length` },
  video: { change: async (p, n) => { await p.ev(`(() => { const a = window.__oxiVideoApp; a.select([]); a.seek(0.4 * ${n}); document.activeElement.blur(); })()`); await p.key('s', { code: 83, codeName: 'KeyS' }); }, count: `window.__oxiVideoApp.project.clips.length` },
};
const want = (process.argv[2] || Object.keys(EDITORS).join()).split(',');

let fail = 0;
const lines = [];
const check = (ok, name, info = '') => { if (!ok) fail++; const s = `${ok ? 'PASS' : 'FAIL'} ${name}${!ok && info !== '' ? `  (${info})` : ''}`; lines.push(s); console.log(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(id) {
  const ed = EDITORS[id], b = await launch(), url = `${BASE}?mode=simple#/t/${id}-editor`;
  const status = (p) => p.ev(`(() => { const s = document.querySelector('.ed-fr-status'); return [s.dataset.state, s.textContent.trim()]; })()`);
  const until = async (p, expr, ms, what) => { for (let i = 0; i < ms / 50; i++) { if (await p.ev(expr).catch(() => false)) return; await sleep(50); } throw new Error(`timed out: ${what}`); };
  const saved = (p) => until(p, `document.querySelector('.ed-fr-status').dataset.state === 'saved'`, 60000, 'saved');
  const visit = async () => {
    const p = await b.page({ theme: 'light' });
    // a page that stops answering fails the check instead of hanging it
    const answer = (what, q) => Promise.race([q, sleep(30000).then(() => { throw new Error(`no answer from the page: ${what.slice(0, 90)}`); })]);
    const { ev, go, key } = p;
    p.send = (m, a) => answer(m, b.send(m, a, p.sessionId));
    p.ev = (x) => answer(x, ev(x));
    p.go = (...a) => answer('opening it', go(...a));
    p.key = (k, o) => answer(`key ${k}`, key(k, o));
    // After a crash Chrome can leave the next navigation waiting on the dead service worker, before any of our
    // code runs. Opening the address again gets through, so do what a person would.
    const opened = await Promise.race([go(url, 300).then(() => true), sleep(4000).then(() => false)]);
    if (!opened) { console.log(`  note  ${id}: the tab hung on opening, opened it again`); await p.go(url, 300); }
    return p;
  };
  const reopen = async () => { const p = await visit(); await saved(p); await sleep(300); return p; };
  try {
    let p = await visit();
    const sample = `[...document.querySelectorAll('.sx-editor-mount button')].find((x) => /sample/i.test(x.textContent) && x.offsetParent)`;
    await until(p, sample.replace(/^/, '!!'), 30000, 'the home screen');
    await sleep(300);
    await p.ev(`${sample}.click()`);
    await saved(p);
    await sleep(id === 'video' ? 1500 : 500);
    const n0 = await p.ev(ed.count);

    await ed.change(p, 1);
    const now = await status(p);
    check(now[1] === 'Saving…', `${id}: a change shows "Saving…" at once`, now.join());
    const n1 = await p.ev(ed.count);
    check(n1 > n0, `${id}: the change is made`, `${n0} → ${n1}`);
    let asked = false;
    b.on((m) => { if (m.method === 'Page.javascriptDialogOpening' && m.sessionId === p.sessionId) asked = true; });
    await b.send('Page.close', {}, p.sessionId).catch(() => {});
    for (let i = 0; i < 20 && !asked; i++) await sleep(50);
    await sleep(500);
    check(asked, `${id}: closing with changes that are in no file warns`);

    p = await reopen();
    check((await p.ev(ed.count)) === n1, `${id}: closed right after the change, reopened: nothing lost`, await p.ev(ed.count));
    check((await status(p))[1] === 'Saved on this device', `${id}: says "Saved on this device"`, (await status(p)).join());

    await ed.change(p, 2);
    const n2 = await p.ev(ed.count);
    await saved(p);
    b.send('Page.crash', {}, p.sessionId).catch(() => {});
    await sleep(500);
    p = await reopen();
    check(n2 > n1 && (await p.ev(ed.count)) === n2, `${id}: a crashed tab comes back complete`, `${n1} → ${n2}, reopened ${await p.ev(ed.count)}`);

    await p.ev(`window.__put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException('full', 'QuotaExceededError'); }; 1`);
    await ed.change(p, 3);
    await until(p, `document.querySelector('.ed-fr-status').dataset.state === 'error'`, 8000, 'the error state').catch(() => {});
    const bad = await status(p);
    check(bad[1] === 'Couldn’t save' && await p.ev(`/storage is full/.test(document.body.innerText)`), `${id}: full storage shows "Couldn’t save" and says why`, bad.join());
    await p.ev(`IDBObjectStore.prototype.put = window.__put; 1`);
    await ed.change(p, 4);
    await saved(p);
    const n4 = await p.ev(ed.count);

    if (id !== 'video') { // the video editor keeps one project
      await p.ev(`document.querySelector('.ed-fr-new').click()`);
      await until(p, `document.querySelector('.ed-fr-dlg [data-id=go]')`, 5000, 'the question');
      await p.ev(`document.querySelector('.ed-fr-dlg [data-id=go]').click()`);
      await until(p, `document.querySelectorAll('.ed-fr-ritem').length === 1 && document.querySelector('.ed-fr-home').offsetParent`, 5000, 'Recent');
      await p.ev(`document.querySelector('.ed-fr-ropen').click()`);
      await saved(p);
      await sleep(300);
      check((await p.ev(ed.count)) === n4, `${id}: opened from Recent with every change, the ones after the failed save included`, `${n4} → ${await p.ev(ed.count)}`);
    } else {
      p = await reopen();
      check((await p.ev(ed.count)) === n4, `${id}: the changes made while storage was full were saved later`, `${n4} → ${await p.ev(ed.count)}`);
    }
    const errors = p.errors.filter((e) => !/ResizeObserver/.test(e));
    check(!errors.length, `${id}: no console errors`, errors.slice(0, 3).join(' | '));
  } catch (e) {
    check(false, `${id}: suite ran to the end`, e.message);
  } finally { b.close(); }
}

for (let i = 0; i < want.length; i += 2) await Promise.all(want.slice(i, i + 2).map(run));
console.log(`${lines.length - fail} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
