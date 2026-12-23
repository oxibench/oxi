// The shared editor frame (editors/frame.js, DESIGN.md §4.1), checked the same way in all six editors
// at 1440×900 and 390×844:
//   - the header has the same slots in the same order
//   - undo and redo are present, with their shortcut in the tooltip
//   - Export opens and lists formats
//   - nothing overflows the viewport, and neither the header nor a toolbar scrolls sideways
//   - no dead button: every header or toolbar button changes something, opens something or is disabled
//   - ⌘S keeps the session and says so; a reload restores it; Back leaves the editor
//   - no console errors
//
//   PORT=8133 node site/scripts/qa-all.mjs --only editor-frame
//   BASE=http://localhost:8191/ node site/scripts/dev/editor-frame.mjs [image,doc,…]
import { launch } from './shell-cdp.mjs';

const BASE = process.env.BASE || `http://localhost:${process.env.PORT || 8133}/`;
const EDITORS = (process.argv[2] || 'image,video,pdf,audio,sheet,doc').split(',');
// Toolbars: the frame's fitted rows and rails, plus the video editor's panel strip and phone bar (a grid that always fits).
const BARS = '.sx-editor-mount .ed-fr-fit, .sx-editor-mount .ed-video-strip, .sx-editor-mount .ed-video-phonebar';
const SLOTS = ['back', 'name', 'status', 'history', 'extra', 'file', 'help', 'more', 'export'];
// What each Export dialog must offer: at least two of these words (the PDF editor writes PDF only, so one).
const FORMATS = /\b(PNG|JPE?G|WebP|AVIF|GIF|TIFF|BMP|MP4|WebM|MOV|GIF|WAV|MP3|FLAC|OGG|Opus|M4A|AAC|PDF|XLSX|CSV|ODS|TSV|DOCX|ODT|HTML|Markdown|TXT|RTF|EPUB)\b/gi;

let pass = 0, fail = 0;
const check = (ok, name, info = '') => { if (ok) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name}${info ? `  (${info})` : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const b = await launch();
try {
  for (const [W, H, mobile] of [[1440, 900, false], [390, 844, true]]) {
    for (const ed of EDITORS) {
      const tag = `${ed} @${W}`;
      const p = await b.page({ width: W, height: H, mobile, theme: W > 500 ? 'light' : 'dark' });
      try {
        await p.go(`${BASE}?mode=simple#/`, 1500);
        // every page starts with nothing saved, so the sample path (not a restored session) is what gets laid out
        await p.ev(`(async () => { for (const d of (await indexedDB.databases()) || []) if (d.name) await new Promise((r) => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = r; }); localStorage.clear(); return 1; })()`);
        await p.go(`${BASE}?mode=simple#/`, 900);
        await p.ev(`location.hash = '#/t/${ed}-editor'; 1`);
        const HDR = `.sx-editor-mount header.ed-fr[data-fr-editor="${ed}"]`;
        for (let i = 0; i < 80 && !(await p.ev(`!!document.querySelector('${HDR}')`)); i++) await sleep(150);
        check(await p.ev(`!!document.querySelector('${HDR}')`), `${tag}: the editor uses the shared frame header`);
        // Empty state: New and Export disabled, the title shown.
        await sleep(600);
        const empty = await p.ev(`(() => { const h = document.querySelector('${HDR}'); return { empty: h.dataset.empty, exp: h.querySelector('[data-fr-slot=export] button').disabled, title: getComputedStyle(h.querySelector('.ed-fr-title')).display !== 'none' }; })()`);
        if (empty.empty === 'true') check(empty.exp && empty.title, `${tag}: empty state shows the title and disables Export`, JSON.stringify(empty));
        // Load the editor's own sample so every control has something to act on.
        await p.ev(`(() => { const b = [...document.querySelectorAll('.sx-editor-mount button')].find((x) => /sample/i.test(x.textContent) && x.offsetParent); if (b) b.click(); return !!b; })()`);
        for (let i = 0; i < 80 && (await p.ev(`document.querySelector('${HDR}').dataset.empty`)) !== 'false'; i++) await sleep(200);
        await sleep(ed === 'video' || ed === 'pdf' ? 2500 : 1200);
        check((await p.ev(`document.querySelector('${HDR}').dataset.empty`)) === 'false', `${tag}: a sample opens and the header leaves its empty state`);

        // Slots, in order.
        const slots = await p.ev(`[...document.querySelectorAll('${HDR} > [data-fr-slot]')].map((s) => s.dataset.frSlot).join()`);
        check(slots === SLOTS.join(), `${tag}: header slots in the shared order`, slots);
        const must = await p.ev(`(() => { const h = document.querySelector('${HDR}'); const vis = (s) => { const e = h.querySelector(s); return !!e && e.offsetParent !== null && e.getBoundingClientRect().width > 0; }; return { back: vis('[data-fr-slot=back] button'), name: vis('[data-fr-slot=name] input'), exp: vis('[data-fr-slot=export] button'), status: !!h.querySelector('[data-fr-slot=status] [role=status]') }; })()`);
        check(must.back && must.name && must.exp && must.status, `${tag}: Back, the name, the status and Export are shown`, JSON.stringify(must));
        const hist = await p.ev(`(() => { const h = document.querySelector('${HDR} [data-fr-slot=history]'); const bs = [...h.querySelectorAll('button')]; return bs.map((x) => ({ l: x.getAttribute('aria-label'), t: x.title, vis: x.offsetParent !== null })); })()`);
        check(hist.length === 2 && /^Undo/.test(hist[0].l) && /^Redo/.test(hist[1].l) && hist.every((x) => x.vis && /\(.+\)/.test(x.t)), `${tag}: Undo and Redo are present, with their shortcuts in the tooltip`, JSON.stringify(hist));
        const st = await p.ev(`document.querySelector('${HDR} [role=status]').dataset.state`);
        check(['saved', 'saving', 'unsaved', 'working'].includes(st), `${tag}: the status line shows the save state`, st);

        // Layout: the header and every toolbar fit; the page does not scroll sideways.
        const fitInfo = await p.ev(`(() => { const h = document.querySelector('${HDR}'); const bars = [...document.querySelectorAll('${BARS}')].filter((x) => x.offsetParent); const r = h.getBoundingClientRect(); const out = [...h.querySelectorAll('button, input')].filter((x) => x.offsetParent && x.getBoundingClientRect().right > innerWidth + 1).map((x) => x.getAttribute('aria-label')); return { head: h.scrollWidth - h.clientWidth, out, right: Math.round(r.right), bars: bars.map((x) => ({ c: x.className.split(' ')[0], dx: x.scrollWidth - x.clientWidth, dy: x.scrollHeight - x.clientHeight })) }; })()`);
        check(fitInfo.head <= 1 && fitInfo.out.length === 0, `${tag}: the header fits in one row`, JSON.stringify(fitInfo));
        check(fitInfo.bars.every((x) => x.dx <= 1 && x.dy <= 1), `${tag}: toolbars fit without scrolling (the rest is in More)`, JSON.stringify(fitInfo.bars));
        const churn = await p.ev(`new Promise((r) => { let n = 0; const mo = new MutationObserver((l) => { n += l.length; }); mo.observe(document.querySelector('${HDR}'), { subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] }); setTimeout(() => { mo.disconnect(); r(n); }, 1000); })`);
        check(churn === 0, `${tag}: the header settles (no layout running every frame)`, `${churn} class changes in 1 s`);
        const ov = await p.overflow();
        check(ov.sw <= ov.vw && ov.bad.length === 0, `${tag}: nothing overflows the viewport`, JSON.stringify(ov));

        // Export opens and lists formats; Esc closes it and stays in the editor.
        await p.ev(`document.querySelector('${HDR} [data-fr-slot=export] button').click(); 1`);
        await sleep(700);
        const expInfo = await p.ev(`(() => { const d = [...document.querySelectorAll('dialog[open], [role=dialog]:not([hidden]), .sx-editor-mount [role=menu]')].filter((x) => x.offsetParent || x.open).pop(); if (!d) return null; const words = new Set((d.innerText.match(${FORMATS}) || []).map((w) => w.toUpperCase().replace('JPG', 'JPEG'))); return { n: words.size, words: [...words].slice(0, 8).join(' ') }; })()`);
        check(expInfo && expInfo.n >= (ed === 'pdf' ? 1 : 2), `${tag}: Export opens and lists formats`, JSON.stringify(expInfo));
        await p.key('Escape', { codeName: 'Escape', code: 27 });
        await sleep(400);
        const after = await p.ev(`({ hash: location.hash, open: !!document.querySelector('dialog[open]') })`);
        if (after.open) await p.ev(`document.querySelectorAll('dialog[open]').forEach((d) => d.close()); 1`);
        check(after.hash.includes(`${ed}-editor`) && !after.open, `${tag}: Esc closes Export and stays in the editor`, JSON.stringify(after));

        // ⌘S keeps the session and says so (desktop keys).
        if (!mobile) {
          await p.ev(`document.activeElement && document.activeElement.blur && document.activeElement.blur(); 1`);
          await p.key('s', { meta: true, codeName: 'KeyS', code: 83 });
          await sleep(900);
          const saved = await p.ev(`({ st: document.querySelector('${HDR} [role=status]').dataset.state, toast: [...document.querySelectorAll('.sx-toast, [class*=toast]')].some((t) => /saved on this device/i.test(t.textContent)) })`);
          check(saved.st === 'saved' && saved.toast, `${tag}: ⌘S saves the session and says "Saved on this device"`, JSON.stringify(saved));
        }

        // Reload: the session comes back, the header still fits and says it is saved.
        await sleep(700);
        await p.go(`${BASE}?mode=simple#/`, 1200);
        await p.ev(`location.hash = '#/t/${ed}-editor'; 1`);
        for (let i = 0; i < 80 && !(await p.ev(`!!document.querySelector('${HDR}') && document.querySelector('${HDR}').dataset.empty === 'false'`)); i++) await sleep(200);
        await sleep(600);
        // a restore may write the session once more ("Saving…"); give it time to finish
        for (let i = 0; i < 25 && (await p.ev(`document.querySelector('${HDR} [role=status]').dataset.state`)) === 'saving'; i++) await sleep(200);
        const back = await p.ev(`(() => { const h = document.querySelector('${HDR}'); if (!h) return null; const out = [...h.querySelectorAll('button, input')].filter((x) => x.offsetParent && x.getBoundingClientRect().right > innerWidth + 1).length; return { empty: h.dataset.empty, st: h.querySelector('[role=status]').dataset.state, over: h.scrollWidth - h.clientWidth, out }; })()`);
        check(back && back.empty === 'false' && back.st === 'saved' && back.over <= 1 && back.out === 0, `${tag}: after a reload the session is back, the header fits and says "saved"`, JSON.stringify(back));

        // No dead buttons: each visible, enabled button in the header and the toolbars must change something.
        await p.ev(`(() => {
          if (window.__frSpy) return 1;
          const S = window.__frSpy = { n: 0 };
          const bump = () => { S.n++; };
          const oc = HTMLInputElement.prototype.click; HTMLInputElement.prototype.click = function () { if (this.type === 'file') { bump(); return; } return oc.call(this); };
          HTMLInputElement.prototype.showPicker = function () { bump(); };
          const ac = HTMLAnchorElement.prototype.click; HTMLAnchorElement.prototype.click = function () { if (this.download) { bump(); return; } return ac.call(this); };
          for (const k of ['showOpenFilePicker', 'showSaveFilePicker']) window[k] = () => { bump(); return Promise.reject(new DOMException('test', 'AbortError')); };
          if (navigator.clipboard) { navigator.clipboard.write = () => { bump(); return Promise.resolve(); }; navigator.clipboard.writeText = () => { bump(); return Promise.resolve(); }; }
          new MutationObserver(bump).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
          document.addEventListener('focusin', bump, true);
          addEventListener('hashchange', bump);
          document.addEventListener('scroll', bump, true);
          return 1;
        })()`);
        const sels = await p.ev(`(() => {
          const out = [];
          const add = (x, where) => { if (!x.offsetParent || x.closest('[hidden]')) return; const r = x.getBoundingClientRect(); if (r.width < 4 || r.height < 4) return; x.dataset.frT = String(out.length); out.push({ i: out.length, where, l: (x.getAttribute('aria-label') || x.title || x.textContent).trim().slice(0, 40), back: x.closest('[data-fr-slot=back]') ? 1 : 0, nw: x.closest('[data-fr-slot=file]') && /New/.test(x.getAttribute('aria-label') || '') ? 1 : 0 }); };
          for (const x of document.querySelectorAll('${HDR} button')) add(x, 'header');
          for (const bar of document.querySelectorAll('${BARS}')) for (const x of bar.querySelectorAll(':scope > button, :scope > * > button')) add(x, bar.className.split(' ')[0]);
          return out;
        })()`);
        // Leaving, starting over and Edit text (it opens the page view, with other tools) go last.
        const view = (x) => /^Edit text/.test(x.l || '') ? 1 : 0;
        sels.sort((a, b2) => (a.back - b2.back) || (a.nw - b2.nw) || (view(a) - view(b2)) || (a.i - b2.i));
        const dead = [];
        let tried = 0;
        for (const s of sels) {
          if (s.back) continue;
          const st0 = await p.ev(`(() => { const x = document.querySelector('[data-fr-t="${s.i}"]'); if (!x || !x.isConnected || !x.offsetParent) return 'gone'; if (x.disabled || x.getAttribute('aria-disabled') === 'true') return 'disabled'; const on = x.getAttribute('aria-pressed') === 'true' || x.getAttribute('aria-selected') === 'true' || x.getAttribute('aria-checked') === 'true'; window.__frSpy.n = 0; x.click(); return on ? 'clicked-on' : 'clicked'; })()`);
          if (!st0.startsWith('clicked')) continue;
          tried++;
          await sleep(350);
          const n = await p.ev(`window.__frSpy.n`);
          // A control that is already on (the current tool, the open panel) may do nothing when pressed again: it shows its state.
          if (!n && st0 !== 'clicked-on') dead.push(`${s.where}: ${s.l}`);
          // Put things back: close dialogs, frame menus and popovers (a press outside them).
          await p.ev(`(() => { document.querySelectorAll('dialog[open]').forEach((d) => d.close()); window.OXI_EDFRAME && window.OXI_EDFRAME.closeMenus(false); document.documentElement.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); document.documentElement.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return 1; })()`);
          await sleep(120);
          if (!(await p.ev(`location.hash.includes('${ed}-editor')`))) { dead.push(`${s.where}: ${s.l} left the editor`); break; }
        }
        check(tried >= 6 && dead.length === 0, `${tag}: no dead buttons (${tried} pressed)`, dead.join(' | '));

        // Back leaves the editor.
        await p.ev(`document.querySelectorAll('dialog[open]').forEach((d) => d.close()); document.querySelector('${HDR} [data-fr-slot=back] button').click(); 1`);
        for (let i = 0; i < 20 && (await p.ev(`location.hash.includes('${ed}-editor')`)); i++) await sleep(150);
        await p.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(500); // changes in no file: it asks first
        check(!(await p.ev(`location.hash.includes('${ed}-editor')`)), `${tag}: Back leaves the editor`);

        const errs = p.errors.filter((e) => !/favicon|Failed to load resource|ERR_/.test(e));
        check(errs.length === 0, `${tag}: no console errors`, errs.slice(0, 3).join(' | '));
      } catch (e) {
        check(false, `${tag}: script error`, String((e && e.stack) || e).slice(0, 400));
      }
      await b.send('Target.closeTarget', { targetId: (await b.send('Target.getTargets')).targetInfos.find((t) => t.type === 'page' && t.url.startsWith(BASE))?.targetId }).catch(() => {});
    }
  }
} finally {
  b.close();
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
