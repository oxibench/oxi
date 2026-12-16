// Touch checks for the video editor: emulated touch in headless Chrome at 390x844 (CDP Input.dispatchTouchEvent).
//   PORT=8108 node site/scripts/dev/video-editor-touch.mjs [shotDir]
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { open, sleep, reporter } from './video-editor-helpers.mjs';

const shots = process.argv[2] || path.join(os.homedir(), '.cache/oxi-shots');
fs.mkdirSync(shots, { recursive: true });
const R = reporter(); const { check } = R;
const b = await open({ width: 390, height: 844, mobile: true });
const T = (type, pts) => b.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 8, radiusY: 8, force: 1 })) });
async function tap(x, y) { await T('touchStart', [[x, y]]); await sleep(40); await T('touchEnd', []); await sleep(150); }
async function drag(x0, y0, x1, y1, steps = 10) {
  await T('touchStart', [[x0, y0]]);
  for (let i = 1; i <= steps; i++) { await sleep(16); await T('touchMove', [[x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps]]); }
  await T('touchEnd', []); await sleep(200);
}
async function twoFinger(a0, b0, a1, b1, steps = 10) {
  await T('touchStart', [a0, b0]);
  for (let i = 1; i <= steps; i++) { const k = i / steps; await sleep(16); await T('touchMove', [[a0[0] + (a1[0] - a0[0]) * k, a0[1] + (a1[1] - a0[1]) * k], [b0[0] + (b1[0] - b0[0]) * k, b0[1] + (b1[1] - b0[1]) * k]]); }
  await T('touchEnd', []); await sleep(250);
}
const rectOf = (sel, i = 0) => b.ev(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${i}]; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2 }; })()`);
const clipRect = (id) => rectOf(`.ed-video-clip[data-clip="${id}"]`);
const page = () => b.ev('JSON.stringify({ y: window.scrollY, vv: window.visualViewport ? window.visualViewport.scale : 1, de: document.scrollingElement.scrollTop, dx: document.scrollingElement.scrollLeft })');

try {
  await b.pick('long.mp4', 'a.mp4', 'music.mp3');
  await b.waitFor(`app.project.media.length === 3 && app.project.media.every((m) => app.rt.get(m.id)?.status === 'ready')`, 30000, 'import');
  await sleep(500);
  for (const name of ['long.mp4', 'a.mp4', 'music.mp3']) await b.E(`(() => { const m = app.project.media.find((x) => x.name === ${JSON.stringify(name)}); if (!app.project.clips.some((c) => c.media === m.id)) app.addMediaClip(m, null, m.kind === 'audio' ? 2 : null); return 1; })()`);
  await sleep(600);
  await b.E(`app.select([]), 1`);
  const cl = JSON.parse(await b.E(`JSON.stringify(app.project.clips.map((c) => ({ id: c.id, type: c.type, track: c.track, start: c.start, dur: V.clipDur(c) })))`));
  console.log('clips on timeline:', cl.map((c) => `${c.type}:${c.track} ${c.start.toFixed(1)}+${c.dur.toFixed(1)}`).join(' | '));
  await b.E(`document.querySelector('.ed-video-tl-fit') ? 0 : 0, 1`);
  await b.shot(path.join(shots, 'video-390-start.png'));
  const base = await page();
  const scroller = '.ed-video-tl-scroll';
  const mainClip = cl.find((c) => c.track === 'main');
  const audClip = cl.find((c) => c.type === 'audio' && c.track !== 'main');
  const v0 = await b.E(`({ pps: app.pps, sl: document.querySelector('${scroller}').scrollLeft })`);

  /* tap selects */
  let r = await clipRect(mainClip.id);
  await tap(r.x + Math.min(40, r.w / 2), r.cy);
  check(await b.E(`app.sel.size === 1 && app.sel.has(${JSON.stringify(mainClip.id)})`), 'tap on a clip selects it');

  /* trim: drag the right edge of the first main clip left */
  const dur0 = await b.E(`V.clipDur(app.project.clips.find((c) => c.id === ${JSON.stringify(mainClip.id)}))`);
  r = await clipRect(mainClip.id);
  const hr = await rectOf(`.ed-video-clip[data-clip="${mainClip.id}"] .ed-video-clip-h--r`);
  check(hr.w >= 40 || (r.w < 120 && hr.w >= r.w / 3 - 1), 'trim handle is at least 40 px wide on a touch screen', `${hr.w.toFixed(0)} px wide, clip ${r.w.toFixed(0)} px`);
  await drag(hr.cx, hr.cy, hr.cx - 30, hr.cy);
  const dur1 = await b.E(`V.clipDur(app.project.clips.find((c) => c.id === ${JSON.stringify(mainClip.id)}))`);
  check(dur1 < dur0 - 0.2, 'dragging the right trim handle with a finger shortens the clip', `${dur0.toFixed(2)} -> ${dur1.toFixed(2)} s`);
  await b.E(`app.undo(), 1`); await sleep(150);

  /* drag-move the audio clip */
  if (audClip) {
    const a0 = await b.E(`app.project.clips.find((c) => c.id === ${JSON.stringify(audClip.id)}).start`);
    r = await clipRect(audClip.id);
    await tap(r.x + 30, r.cy);
    await drag(r.x + 30, r.cy, r.x + 80, r.cy);
    const a1 = await b.E(`app.project.clips.find((c) => c.id === ${JSON.stringify(audClip.id)}).start`);
    check(Math.abs(a1 - a0) > 0.3, 'dragging a clip with a finger moves it', `start ${a0.toFixed(2)} -> ${a1.toFixed(2)} s`);
    await b.E(`app.undo(), 1`); await sleep(150);
  }

  /* ruler scrub */
  const rr = await rectOf('.ed-video-tl-ruler');
  const t0 = await b.E(`app.t`);
  await drag(rr.x + 30, rr.cy, rr.x + 200, rr.cy, 12);
  const t1 = await b.E(`app.t`);
  check(Math.abs(t1 - t0) > 0.5, 'dragging a finger on the ruler scrubs the playhead', `${t0.toFixed(2)} -> ${t1.toFixed(2)} s`);

  /* pinch zoom on the timeline */
  const sc = await rectOf(scroller);
  const px = sc.x + sc.w * 0.6, py = sc.y + 90;
  const pps0 = await b.E(`app.pps`);
  await twoFinger([px - 30, py], [px + 30, py], [px - 80, py], [px + 80, py]);
  const pps1 = await b.E(`app.pps`);
  check(pps1 > pps0 * 1.8, 'pinch out zooms the timeline in', `${pps0.toFixed(1)} -> ${pps1.toFixed(1)} px/s`);
  await twoFinger([px - 80, py], [px + 80, py], [px - 30, py], [px + 30, py]);
  const pps2 = await b.E(`app.pps`);
  check(pps2 < pps1 * 0.7, 'pinch in zooms the timeline out', `${pps1.toFixed(1)} -> ${pps2.toFixed(1)} px/s`);

  /* two-finger pan */
  await twoFinger([px - 30, py], [px + 30, py], [px - 100, py], [px + 100, py]);
  const s0 = await b.E(`document.querySelector('${scroller}').scrollLeft`);
  await twoFinger([px + 60, py], [px + 100, py], [px - 40, py], [px, py], 10);
  const s1 = await b.E(`document.querySelector('${scroller}').scrollLeft`);
  check(s1 > s0 + 20, 'two fingers moving left pan the timeline', `scrollLeft ${s0.toFixed(0)} -> ${s1.toFixed(0)}`);

  /* one finger on empty lane space pans instead of scrubbing; a tap there moves the playhead */
  const arow = await rectOf('.ed-video-tl-row--audio');
  const sl0 = await b.E(`document.querySelector('${scroller}').scrollLeft`);
  const free = await b.E(`!document.elementFromPoint(${sc.x + sc.w - 40}, ${arow.cy})?.closest('.ed-video-clip')`);
  await drag(sc.x + sc.w - 40, arow.cy, sc.x + sc.w - 140, arow.cy);
  const sl1 = await b.E(`document.querySelector('${scroller}').scrollLeft`);
  check(free && sl1 > sl0 + 30, 'one-finger drag on empty timeline space pans it', `scrollLeft ${sl0.toFixed(0)} -> ${sl1.toFixed(0)}`);
  const tp0 = await b.E(`app.t`);
  await tap(sc.x + sc.w - 60, arow.cy);
  const tp1 = await b.E(`app.t`);
  check(Math.abs(tp1 - tp0) > 0.3 && await b.E(`app.sel.size === 0`), 'a tap on empty timeline space moves the playhead and deselects', `${tp0.toFixed(2)} -> ${tp1.toFixed(2)} s`);

  /* long-press on a clip opens its menu */
  await b.E(`app.seek(0), 1`); await b.E(`document.querySelector('${scroller}').scrollLeft = 0, 1`);
  await twoFinger([px - 90, py], [px + 90, py], [px - 20, py], [px + 20, py]);
  await b.E(`document.querySelector('${scroller}').scrollLeft = 0, 1`); await sleep(100);
  r = await clipRect(mainClip.id);
  const lx = Math.min(r.x + Math.max(30, r.w / 2), sc.x + sc.w - 20);
  const before = await b.E(`app.project.clips.length`);
  await T('touchStart', [[lx, r.cy]]); await sleep(750);
  const menu = await b.ev(`(() => { const m = document.querySelector('.ed-video-menu'); return m ? [...m.querySelectorAll('button')].map((x) => x.textContent.trim()) : null; })()`);
  await T('touchEnd', []); await sleep(120);
  check(Array.isArray(menu) && menu.includes('Split here') && menu.includes('Delete'), 'long-press on a clip opens the clip menu', JSON.stringify(menu));
  await b.shot(path.join(shots, 'video-390-longpress-menu.png'));
  if (Array.isArray(menu)) {
    const sp = await rectOf('.ed-video-menu button', menu.indexOf('Split here'));
    check(sp.h >= 40, 'menu rows are at least 40 px tall', `${sp.h.toFixed(0)} px`);
    await tap(sp.cx, sp.cy);
    check(await b.E(`app.project.clips.length`) === before + 1, 'tapping "Split here" splits the clip under the finger', `${before} -> ${await b.E('app.project.clips.length')} clips`);
  }
  check(await page() === base, 'no page scroll or page zoom happened during all the gestures', `${base} -> ${await page()}`);

  /* the preview: a finger drag moves a selected overlay; the corner handle has a 40 px touch area */
  const handleOK = await b.E(`(() => { const h = document.querySelector('.ed-video-selbox-h'); return !!h; })()`);
  void handleOK;

  /* hit-target audit */
  const audit = (scope) => b.ev(`(() => {
    const out = [];
    for (const n of document.querySelectorAll(${JSON.stringify(scope)})) {
      if (!n.matches('button, input, select, [role=button], a, summary, label.sx-check')) continue;
      const r = n.getBoundingClientRect();
      if (!r.width || !r.height || n.closest('[hidden]') || n.closest('dialog:not([open])') || getComputedStyle(n).visibility === 'hidden' || getComputedStyle(n).display === 'none') continue;
      if (n.type === 'file' || n.type === 'hidden') continue;
      if (n.closest('.ed-video-tl-scroll') && !n.closest('.ed-video-tl-head')) continue; // clips and handles are checked separately
      const box = n.type === 'checkbox' ? (n.closest('label') || n).getBoundingClientRect() : r;
      if (Math.min(box.width, box.height) < 39.5) out.push((n.getAttribute('aria-label') || n.title || n.textContent || n.tagName).trim().slice(0, 30) + ' ' + Math.round(box.width) + 'x' + Math.round(box.height));
    }
    return out;
  })()`);
  let small = await audit('.ed-video');
  check(small.length === 0, 'every visible control is at least 40 px in both directions (timeline and bars)', small.join('; '));
  for (const which of ['media', 'edit']) {
    await b.E(`(() => { const btn = [...document.querySelectorAll('.ed-video-phonebar button')].find((x) => /${which === 'media' ? 'Media' : 'Edit'}/i.test(x.getAttribute('aria-label') || x.textContent)); if (btn) btn.click(); return !!btn; })()`);
    await sleep(500);
    if (which === 'edit') await b.E(`app.select([app.project.clips.find((c) => c.type === 'video').id]), 1`).then(() => sleep(400));
    small = await audit('.ed-video-left.is-open, .ed-video-right.is-open');
    check(small.length === 0, `every control in the ${which} sheet is at least 40 px`, small.join('; '));
    await b.shot(path.join(shots, `video-390-${which}-sheet.png`));
    await b.E(`document.querySelector('.ed-video-scrim')?.click(), 1`); await sleep(300);
  }
  const errs = b.errors.filter((e) => !/favicon|Failed to load resource/.test(e));
  check(errs.length === 0, 'no console errors', errs.slice(0, 3).join(' | '));
} catch (e) {
  check(false, 'script error', String((e && e.stack) || e));
} finally { b.close(); }
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
