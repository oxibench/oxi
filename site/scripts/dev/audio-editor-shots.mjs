// Screenshots of the audio editor at desktop and phone width, dark and light, in a few states.
//   PORT=8105 node site/scripts/dev/audio-editor-shots.mjs <fixtureDir> <outDir>
import { launch, sleep } from './audio-editor-lib.mjs';
import path from 'node:path';
import fs from 'node:fs';
const [, , fix, out] = process.argv;
fs.mkdirSync(out, { recursive: true });
const base = `http://localhost:${process.env.PORT || 8105}/?mode=simple`;
let bad = 0;
for (const [w, h, mobile] of [[1440, 900, false], [390, 844, true], [768, 1024, false]]) {
  for (const theme of ['dark', 'light']) {
    const b = await launch({ width: w, height: h, mobile, scheme: theme });
    try {
      await b.goto(base, 1500);
      await b.setTheme(theme);
      await b.mountEditor();
      const tag = `${w}-${theme}`;
      await b.shot(path.join(out, `1-empty-${tag}.png`));
      await b.ev(`[...document.querySelectorAll('.ed-audio-empty button')].find((x) => /sample/i.test(x.textContent)).click(); true`);
      await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 2', 15000);
      await b.setFiles([path.join(fix, 'b.mp3')]);
      await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 3', 15000);
      await sleep(700);
      // style: fade, marker, range
      const sl = (label, v) => b.ev(`(() => { const s = document.querySelector('.ed-audio-insp input[aria-label="${label}"]'); if (!s) return; s.value = '${v}'; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await sl('Fade in', 1.5); await sl('Fade out', 2); await sl('Gain', -3);
      await b.key('Home'); await sleep(50);
      await b.ev('document.querySelector(".ed-audio-lanes").scrollTop = 0; true');
      await b.key('m');
      await b.shot(path.join(out, `2-clip-${tag}.png`));
      // range selection
      await b.key('r');
      const r = await b.rect('.ed-audio-lanecv', 0), v = await b.editor('E.view');
      const X = (t) => r.x + v.pps * (t - v.t0);
      await b.drag(X(3), r.y + 60, X(7), r.y + 60, 8, mobile ? {} : {});
      await sleep(200);
      await b.shot(path.join(out, `3-range-${tag}.png`));
      if (mobile) {
        await b.ev(`document.querySelector('[data-id=insp]').click(); true`);
        await sleep(400);
        await b.shot(path.join(out, `4-sheet-${tag}.png`));
        await b.ev(`document.querySelector('[data-id=insp]').click(); true`);
        await sleep(300);
      }
      // export dialog
      await b.ev(`document.querySelector('[data-id=export]').click(); true`);
      await sleep(400);
      await b.shot(path.join(out, `5-export-${tag}.png`));
      await b.key('Escape');
      await sleep(200);
      // shortcuts overlay
      if (!mobile) {
        await b.key('?'); await sleep(300);
        await b.shot(path.join(out, `6-keys-${tag}.png`));
        await b.key('Escape');
      }
      const ov = await b.ev(`(() => { const d = document.documentElement; return { sw: d.scrollWidth, cw: d.clientWidth, root: (() => { const r = document.querySelector('.ed-audio'); return [r.scrollWidth, r.clientWidth]; })() }; })()`);
      console.log(tag, 'overflow', JSON.stringify(ov), 'errors', b.errors.length ? b.errors : 'none');
      if (ov.sw > ov.cw + 1 || b.errors.length) bad++;
    } finally { await b.close(); }
  }
}
process.exit(bad ? 1 : 0);
