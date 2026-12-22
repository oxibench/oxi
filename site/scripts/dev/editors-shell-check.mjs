// Verifies an editor inside the real app shell (#/t/<tool>): back button, ctx.acceptFiles (drop + paste), Esc, screenshots, console.
//   PORT=8108 node site/scripts/dev/editors-shell-check.mjs audio-editor|video-editor|doc-editor|sheet-editor [shotDir]
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { launch } from './video-editor-cdp.mjs';
import { sleep, reporter, FX, BASE } from './video-editor-helpers.mjs';

// Editors with their own shell suite (document, spreadsheet) run it instead; it checks the same contract.
if (process.argv[2] && fs.existsSync(new URL(`./${process.argv[2]}-shell.mjs`, import.meta.url))) {
  await import(`./${process.argv[2]}-shell.mjs`);
  process.exit(process.exitCode || 0);
}

const tool = process.argv[2] || 'video-editor';
const shots = process.argv[3] || path.join(os.homedir(), '.cache/oxi-shots');
fs.mkdirSync(shots, { recursive: true });
const kind = tool === 'audio-editor' ? 'audio' : 'video';
const root = tool === 'audio-editor' ? '.ed-audio' : '.ed-video';
const R = reporter(); const { check } = R;
for (const [W, H, mobile] of [[1440, 900, false], [390, 844, true]]) {
  const b = await launch({ width: W, height: H, mobile, dark: true });
  const errors = [];
  b.logs.push = ((o) => function (...a) { for (const x of a) errors.push(typeof x === 'string' ? x : JSON.stringify(x).slice(0, 300)); return o.apply(this, a); })(b.logs.push);
  const tag = `${tool} @${W}`;
  try {
    // Come from the home page so "back" has somewhere to go.
    await b.send('Page.navigate', { url: BASE + '?mode=simple#/' }); await sleep(1800);
    await b.ev(`location.hash = '#/t/${tool}'; 1`);
    for (let i = 0; i < 100; i++) { if (await b.ev(`!!document.querySelector('${root}')`)) break; await sleep(150); }
    // The video editor mounts its root with an "Opening" message first; the header arrives with the rest of its scripts.
    for (let i = 0; i < 130; i++) { if (await b.ev(`!!document.querySelector('${root}-back')`)) break; await sleep(150); }
    await sleep(900);
    check(await b.ev(`!!document.querySelector('.sx-editor-mount ${root}')`), `${tag}: the editor opens inside .sx-editor-mount`);
    const fit = await b.ev(`(() => { const m = document.querySelector('.sx-editor-mount'); const r = m.getBoundingClientRect(); return { top: r.top, h: r.height, vh: innerHeight, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, sh: document.scrollingElement.scrollHeight }; })()`);
    check(Math.abs(fit.top + fit.h - fit.vh) <= 1 && fit.sw <= fit.cw, `${tag}: fills the viewport under the nav and does not scroll the page`, JSON.stringify(fit));
    await b.shot(path.join(shots, `shell-${tool}-${W}-empty.png`));
    // Back button.
    const backSel = kind === 'audio' ? '.ed-audio-back' : '.ed-video-back';
    const hasBack = await b.ev(`!!document.querySelector(${JSON.stringify(backSel)})`);
    check(hasBack, `${tag}: "← Tools" back button is shown`);
    // Drop a file anywhere on the page (shell -> ctx.acceptFiles -> editor).
    const { root: doc } = await b.send('DOM.getDocument', { depth: -1, pierce: true });
    await b.ev(`(() => { const i = document.createElement('input'); i.type = 'file'; i.id = '__src'; i.multiple = true; document.body.append(i); return 1; })()`);
    const { nodeId } = await b.send('DOM.querySelector', { nodeId: doc.nodeId, selector: '#__src' });
    await b.send('DOM.setFileInputFiles', { nodeId, files: [path.join(FX, kind === 'audio' ? 'a.wav' : 'a.mp4')] });
    await b.ev(`(() => { const dt = new DataTransfer(); for (const f of document.getElementById('__src').files) dt.items.add(f); const t = document.querySelector('header, nav, body'); for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })); return 1; })()`);
    const probe = kind === 'audio'
      ? `(() => { const E = document.querySelector('.sx-editor-mount').oxiAudio; return !!E && E.state.tracks.some((t) => t.clips.length > 0); })()`
      : `(() => { const a = window.__oxiVideoApp; return !!a && a.project.clips.length > 0; })()`;
    let ok = false; for (let i = 0; i < 100 && !ok; i++) { ok = await b.ev(probe).catch(() => false); if (!ok) await sleep(150); }
    check(ok, `${tag}: a file dropped anywhere on the page lands in the editor`);
    // Paste a second file.
    await b.send('DOM.setFileInputFiles', { nodeId, files: [path.join(FX, kind === 'audio' ? 'b.mp3' : 'pic.png')] });
    const countJs = kind === 'audio' ? `document.querySelector('.sx-editor-mount').oxiAudio.state.tracks.reduce((n, t) => n + t.clips.length, 0)` : `window.__oxiVideoApp.project.media.length`;
    const n0 = await b.ev(countJs);
    await b.ev(`(() => { const dt = new DataTransfer(); for (const f of document.getElementById('__src').files) dt.items.add(f); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return 1; })()`);
    let n1 = n0; for (let i = 0; i < 100 && n1 === n0; i++) { await sleep(150); n1 = await b.ev(countJs); }
    check(n1 > n0, `${tag}: a file pasted anywhere on the page lands in the editor`, `${n0} -> ${n1} ${kind === 'audio' ? 'clips' : 'media items'}`);
    await sleep(700);
    await b.shot(path.join(shots, `shell-${tool}-${W}-loaded.png`));
    // Esc: with a selection it deselects and stays; with nothing to dismiss the shell leaves.
    const sel = kind === 'audio'
      ? `(() => { const E = document.querySelector('.sx-editor-mount').oxiAudio; return E.selection.clips.length; })()`
      : `window.__oxiVideoApp.sel.size`;
    if (kind === 'video') await b.ev(`window.__oxiVideoApp.select([window.__oxiVideoApp.project.clips[0].id]); 1`);
    else { const r = await b.ev(`(() => { const r = document.querySelector('.ed-audio-lanecv').getBoundingClientRect(); return { x: r.left + 60, y: r.top + 40 }; })()`); await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: r.x, y: r.y, button: 'left', clickCount: 1, buttons: 1 }); await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: r.x, y: r.y, button: 'left', clickCount: 1 }); }
    await sleep(200);
    const had = await b.ev(sel);
    const esc = async () => { await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' }); await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape' }); await sleep(400); };
    await esc();
    const stayed = await b.ev(`location.hash.includes('${tool}') && !!document.querySelector('${root}')`);
    check(had > 0 && stayed && (await b.ev(sel)) === 0, `${tag}: Esc with a selection deselects and stays in the editor`, `selection ${had} -> ${await b.ev(sel)}`);
    await esc();
    await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); // changes in no file: it asks first
    for (let i = 0; i < 20 && (await b.ev(`location.hash.includes('${tool}')`)); i++) await sleep(150);
    check(!(await b.ev(`location.hash.includes('${tool}')`)), `${tag}: Esc with nothing to dismiss leaves the editor`, await b.ev('location.hash'));
    // Back button.
    await b.ev(`location.hash = '#/t/${tool}'; 1`);
    for (let i = 0; i < 100; i++) { if (await b.ev(`!!document.querySelector('${root}')`)) break; await sleep(150); }
    await sleep(700);
    const clicked = await b.ev(`(() => { const e = document.querySelector(${JSON.stringify(backSel)}); if (!e) return false; e.click(); return true; })()`);
    await sleep(400); await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); // changes in no file: it asks first
    for (let i = 0; i < 20 && (await b.ev(`location.hash.includes('${tool}')`)); i++) await sleep(150);
    check(clicked && !(await b.ev(`location.hash.includes('${tool}')`)), `${tag}: the back button leaves the editor`, await b.ev('location.hash'));
    const errs = errors.filter((e) => !/favicon|Failed to load resource|ERR_/.test(e));
    check(errs.length === 0, `${tag}: no console errors`, errs.slice(0, 3).join(' | '));
  } catch (e) { check(false, `${tag}: script error`, String((e && e.stack) || e).slice(0, 400)); }
  finally { b.close(); }
}
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
