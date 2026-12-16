// Screenshots of the image editor at 1440 and 390 px, dark and light. Serve the site on :8102 first.
//   node site/scripts/dev/image-editor-shots.mjs [outDir]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, mountEditor } from './image-editor-cdp.mjs';

const out = process.argv[2] || path.join(os.tmpdir(), 'oxi-imged-shots');
fs.mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const E = `document.querySelector('.ed-image').__oxiImageEditor`;
let errors = [];

const only = process.argv[3] || '';
for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true]]) {
  for (const scheme of ['dark', 'light']) {
    if (only && !`${w}-${scheme}`.includes(only)) continue;
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-imged-shot-'));
    const b = await launch({ width: w, height: h, mobile, scheme, profile });
    const tag = `${w}-${scheme}`;
    try {
      await mountEditor(b, { theme: scheme });
      await sleep(300);
      await b.shot(path.join(out, `${tag}-0-empty.png`));
      await b.ev(`[...document.querySelectorAll('.ed-image button')].find((x) => /sample/i.test(x.textContent)).click()`);
      await b.until(`document.querySelector('.ed-image.has-doc')`, 20000);
      await sleep(800);
      await b.shot(path.join(out, `${tag}-1-photo.png`));
      // Text + shape so the layer UI has content.
      await b.ev(`(() => { const e = ${E}; e.setTool('text'); })()`);
      const [tx, ty] = await b.ev(`(() => { const r = document.querySelector('.ed-image-canvas').getBoundingClientRect(); const [x, y] = ${E}.toS(${E}.S.doc.w * 0.3, ${E}.S.doc.h * 0.3); return [r.x + x, r.y + y]; })()`);
      await b.click(tx, ty); await sleep(150); await b.type('Golden hour'); await b.key('Escape'); await sleep(300);
      await b.shot(path.join(out, `${tag}-2-text.png`));
      await b.ev(`${E}.setTool('crop')`); await sleep(400);
      await b.shot(path.join(out, `${tag}-3-crop.png`));
      await b.key('Escape'); await b.ev(`${E}.setTool('move')`);
      for (const tab of ['Adjust', 'Filters', 'Layers']) {
        await b.ev(`(() => { const t = [...document.querySelectorAll('.ed-image-tab')].find((x) => x.textContent.trim() === ${JSON.stringify(tab)}); if (t) t.click(); })()`);
        if (tab === 'Filters') await b.until(`[...document.querySelectorAll('.ed-image-fcanvas')].every((c) => c.width > 1)`, 30000).catch(() => {});
        await sleep(400);
        await b.shot(path.join(out, `${tag}-4-${tab.toLowerCase()}.png`));
      }
      await b.key('e', { modifiers: 4 }); await sleep(1500);
      await b.shot(path.join(out, `${tag}-5-export.png`));
      await b.key('Escape'); await sleep(200);
      await b.key('?', { text: '?' }); await sleep(300);
      await b.shot(path.join(out, `${tag}-6-help.png`));
    } catch (e) { errors.push(`${tag}: ${e.stack || e}`); }
    errors = errors.concat(b.errors.map((x) => `${tag}: ${x}`));
    b.close();
  }
}
console.log(out);
console.log(errors.length ? errors.join('\n') : 'no console errors');
