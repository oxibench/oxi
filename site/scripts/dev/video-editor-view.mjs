#!/usr/bin/env node
// What the owner found by using the editor (2026-12-22): with the timeline scrolled sideways the clips covered the track
// names, the sample project ended in three seconds of black, and the preview was black at the end of any project.
//   BASE=http://localhost:8101/ node site/scripts/dev/video-editor-view.mjs      SHOTS=dir saves images
import { launch } from './shell-cdp.mjs';

const base = process.env.BASE || `http://localhost:${process.env.PORT || 8101}/`;
let fails = 0, n = 0;
const ok = (name, cond, info = '') => { n++; if (!cond) fails++; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${info ? ` — ${info}` : ''}`); };
const b = await launch();
try {
  const p = await b.page({ width: 1920, height: 960, theme: 'light' });
  const waitFor = async (expr, ms) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await p.sleep(150)) if (await p.ev(expr)) return; throw new Error(`timeout: ${expr.slice(0, 90)}`); };
  await p.go(`${base}?mode=simple#/t/video-editor`, 1500);
  await waitFor(`[...document.querySelectorAll('.ed-video-empty button')].some((e) => /sample/i.test(e.textContent) && !e.disabled)`, 20000);
  await p.ev(`[...document.querySelectorAll('.ed-video-empty button')].find((e) => /sample/i.test(e.textContent)).click()`);
  await waitFor(`document.querySelectorAll('.ed-video-clip').length >= 5`, 60000);
  await p.sleep(1500);
  const lengths = await p.ev(`[...document.querySelectorAll('.ed-video-tl-lane')].map((l) => Math.max(0, ...[...l.querySelectorAll('.ed-video-clip')].map((c) => c.offsetLeft + c.offsetWidth)))`);
  const main = lengths[1], sound = lengths[2];
  ok('sample: the music ends with the pictures', main > 0 && Math.abs(main - sound) <= 3, JSON.stringify(lengths));

  await p.key('End', { code: 35 }); await p.sleep(1200);
  const light = await p.ev(`(() => { const c = document.querySelector('.ed-video-stage canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let lit = 0, all = 0; for (let i = 0; i < d.length; i += 4 * 997) { all++; if (d[i] + d[i + 1] + d[i + 2] > 60) lit++; } return lit / all; })()`);
  ok('the end of the project shows its last frame', light > 0.5, `${Math.round(light * 100)} % of the picture is not black`);
  if (process.env.SHOTS) await p.shot(`${process.env.SHOTS}/video-end.png`, false);

  for (const sel of [false, true]) {
    if (sel) await p.ev(`document.querySelector('.ed-video-clip').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); document.querySelector('.ed-video-clip').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 })); 1`);
    await p.ev(`(() => { const s = document.querySelector('.ed-video-tl-scroll'); for (let i = 0; i < 3; i++) document.querySelector('.ed-video-zoomgroup [aria-label*="Zoom in"]').click(); s.scrollLeft = 90; })()`);
    await p.sleep(500);
    const heads = await p.ev(`[...document.querySelectorAll('.ed-video-tl-head')].map((h) => { const r = h.getBoundingClientRect(); return [0.1, 0.5, 0.97].every((f) => h.contains(document.elementFromPoint(r.left + r.width * f, r.top + r.height / 2))); })`);
    const left = await p.ev(`document.querySelector('.ed-video-tl-scroll').scrollLeft`);
    ok(`track names stay on top of the clips when the timeline is scrolled${sel ? ' (clip selected)' : ''}`, left > 0 && heads.length >= 3 && heads.every(Boolean), JSON.stringify({ left, heads }));
    if (process.env.SHOTS) await p.shot(`${process.env.SHOTS}/video-scrolled-${sel ? 'sel' : 'plain'}.png`, false);
  }
  const rail = await p.ev(`[...document.querySelectorAll('.ed-video-tab')].map((t) => { const s = t.querySelector('span').getBoundingClientRect(), r = t.getBoundingClientRect(); return Math.round(Math.min(s.left - r.left, r.right - s.right)); })`);
  ok('side tab labels have room around them', rail.every((x) => x >= 3), JSON.stringify(rail));
  ok('no console errors', !p.errors.length, p.errors.join(' | ').slice(0, 300));
} finally { b.close(); }
console.log(`${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
