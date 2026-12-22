// First visit: a file dropped while an editor's scripts are still loading must open once the editor is ready (all six editors, in the real shell).
// Second visit: the same with a saved session. The session must survive, with the new file added; the document editor holds one document, so it asks first.
//   PORT=8108 node site/scripts/dev/editors-early-drop.mjs [editor ...]
import { launch } from './video-editor-cdp.mjs';
import { sleep, reporter, BASE } from './video-editor-helpers.mjs';

// The files are made in the page. `seen` says the dropped file is open in the editor, `count` that it is there once.
const EDITORS = {
  'doc-editor': { file: `new File(['Early drop paragraph'], 'early.txt', { type: 'text/plain' })`, seen: `/Early drop paragraph/.test(M.textContent)`, file2: `new File(['Another paragraph entirely'], 'second.txt', { type: 'text/plain' })`, both: `/Another paragraph entirely/.test(M.textContent) && !document.querySelector('.ed-fr-dlg')`, says: 'the new file opens without a question, as the first one was never changed' },
  'sheet-editor': { file: `new File(['early,drop\\n41,42\\n'], 'early.csv', { type: 'text/csv' })`, seen: `/early/.test(M.innerText) && !!M.oxiSheet`, file2: `new File(['x,y\\n1,2\\n'], 'second.csv', { type: 'text/csv' })`, both: `/second/.test(M.innerText + [...M.querySelectorAll('input')].map((i) => i.value).join())` },
  'image-editor': { file: `png`, seen: `/early/.test(M.innerText + [...M.querySelectorAll('input')].map((i) => i.value).join())`, count: `[...M.querySelectorAll('*')].find((n) => n.__oxiImageEditor).__oxiImageEditor.S.doc.layers.length` },
  'pdf-editor': { file: `pdf`, seen: `/early/.test(M.innerText + [...M.querySelectorAll('input')].map((i) => i.value).join())`, count: `+(/(\\d+) pages?/.exec(M.innerText) || [0, 0])[1]` },
  'audio-editor': { file: `wav`, seen: `!!M.oxiAudio && M.oxiAudio.state.tracks.some((t) => t.clips.length)`, count: `M.oxiAudio.state.tracks.reduce((n, t) => n + t.clips.length, 0)` },
  'video-editor': { file: `png`, seen: `!!window.__oxiVideoApp && window.__oxiVideoApp.project.media.length > 0`, count: `window.__oxiVideoApp.project.media.length` },
};
const MAKE = `
  const cv = document.createElement('canvas'); cv.width = 64; cv.height = 48; const g = cv.getContext('2d'); g.fillStyle = '#c33'; g.fillRect(0, 0, 64, 48);
  const png = new File([await new Promise((r) => cv.toBlob(r, 'image/png'))], 'early.png', { type: 'image/png' });
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>'];
  let p = '%PDF-1.4\\n'; const at = []; objs.forEach((o, i) => { at.push(p.length); p += (i + 1) + ' 0 obj' + o + 'endobj\\n'; });
  const x = p.length; p += 'xref\\n0 4\\n0000000000 65535 f \\n' + at.map((n) => String(n).padStart(10, '0') + ' 00000 n \\n').join('') + 'trailer<</Size 4/Root 1 0 R>>\\nstartxref\\n' + x + '\\n%%EOF';
  const pdf = new File([p], 'early.pdf', { type: 'application/pdf' });
  const n = 8000, dv = new DataView(new ArrayBuffer(44 + n * 2)); const str = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, 8000, true); dv.setUint32(28, 16000, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); str(36, 'data'); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.sin(i / 5) * 9000, true);
  const wav = new File([dv.buffer], 'early.wav', { type: 'audio/wav' });`;

const R = reporter(); const { check } = R;
const only = process.argv.slice(2);
await Promise.all(Object.entries(EDITORS).filter(([id]) => !only.length || only.includes(id)).map(async ([id, T]) => {
  const b = await launch({});
  const errors = [];
  b.on('Runtime.exceptionThrown', (e) => errors.push(e.exceptionDetails.exception?.description || e.exceptionDetails.text));
  try {
    await b.send('Page.navigate', { url: BASE + '?mode=simple#/' });
    for (let i = 0; i < 100 && !(await b.ev(`!!(window.OXI_ENGINES && window.OXI_ENGINES.editor && document.querySelector('.sx-dropov'))`).catch(() => false)); i++) await sleep(150);
    await sleep(500);
    const q = (e) => b.ev(`(() => { const M = document.querySelector('.sx-editor-mount'); return ${e}; })()`).catch(() => false);
    const until = async (e) => { let ok = false; for (let i = 0; i < 130 && !ok; i++) { ok = await q(e); if (!ok) await sleep(150); } return ok; };
    const ready = `!!M && !document.querySelector('.sx-edskel')`;
    const earlyDrop = (file) => b.ev(`(async () => { ${MAKE}
      const file = ${file};
      const skel = new Promise((res) => { const mo = new MutationObserver(() => { if (document.querySelector('.sx-edskel')) { mo.disconnect(); res(true); } }); mo.observe(document.body, { childList: true, subtree: true }); setTimeout(() => res(false), 8000); });
      location.hash = '#/t/${id}';
      if (!(await skel)) return 'no loading state';
      const dt = new DataTransfer(); dt.items.add(file);
      for (const type of ['dragenter', 'dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
      return document.body.innerText.includes('will open when the editor is ready') ? 'held' : 'not announced'; })()`);
    // First visit.
    let drop = await earlyDrop(T.file);
    check(drop === 'held', `${id}: a file dropped while it loads is announced as waiting`, drop);
    check(await until(`${ready} && (${T.seen})`), `${id}: the file opens once the editor is ready`);
    await sleep(700);
    if (T.count) { const n = await q(T.count); check(n === 1, `${id}: it is added once`, String(n)); }
    check(!(await b.ev(`/Restored your last/.test(document.body.innerText)`)), `${id}: a first visit does not claim to restore a session`);
    // Second visit: leave (which saves), reload, drop again while it loads.
    await sleep(1500);
    await b.ev(`location.hash = '#/'; 1`); await sleep(700);
    await b.ev(`document.querySelector('.ed-fr-dlg [data-id=go]')?.click()`); await sleep(1000); // changes in no file: it asks first
    await b.send('Page.reload'); await sleep(1500);
    for (let i = 0; i < 100 && !(await b.ev(`!!(window.OXI_ENGINES && window.OXI_ENGINES.editor && document.querySelector('.sx-dropov'))`).catch(() => false)); i++) await sleep(150);
    await sleep(500);
    drop = await earlyDrop(T.file2 || T.file);
    check(drop === 'held', `${id}: second visit, dropped while it loads`, drop);
    if (T.count) {
      await until(`${ready} && (${T.count}) >= 2`); await sleep(700);
      const n = await q(T.count);
      check(n === 2, `${id}: the saved session is kept and the new file joins it`, String(n));
    } else check(await until(`${ready} && (${T.both})`), `${id}: second visit, ${T.says || 'the file opens'}`);
    check(!errors.length, `${id}: no errors`, errors.join(' | ').slice(0, 300));
    if (process.env.SHOTS) await b.shot(`${process.env.SHOTS}/early-${id}.png`);
  } catch (e) { check(false, `${id}: finished`, e.message); }
  await b.close();
}));
console.log(`${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
