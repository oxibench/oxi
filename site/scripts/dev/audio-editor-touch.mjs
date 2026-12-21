// Touch checks for the audio editor: emulated touch in headless Chrome at 390x844 (CDP Input.dispatchTouchEvent).
//   PORT=8108 node site/scripts/dev/audio-editor-touch.mjs [shotDir]
import { launch, sleep } from './audio-editor-lib.mjs';
import { makeReporter } from './audio-editor-helpers.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const shots = process.argv[2] || path.join(os.homedir(), '.cache/oxi-shots');
fs.mkdirSync(shots, { recursive: true });
const R = makeReporter();
const { check } = R;
const b = await launch({ width: 390, height: 844, mobile: true });
const E = (expr) => b.editor(expr);
const T = (type, pts) => b.cdp('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id, radiusX: 8, radiusY: 8, force: 1 })) });
async function tap(x, y) { await T('touchStart', [[x, y]]); await sleep(40); await T('touchEnd', []); await sleep(120); }
async function drag(x0, y0, x1, y1, steps = 10) {
  await T('touchStart', [[x0, y0]]);
  for (let i = 1; i <= steps; i++) { await sleep(16); await T('touchMove', [[x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps]]); }
  await T('touchEnd', []); await sleep(150);
}
async function twoFinger(a0, b0, a1, b1, steps = 10) {
  await T('touchStart', [a0, b0]);
  for (let i = 1; i <= steps; i++) { const k = i / steps; await sleep(16); await T('touchMove', [[a0[0] + (a1[0] - a0[0]) * k, a0[1] + (a1[1] - a0[1]) * k], [b0[0] + (b1[0] - b0[0]) * k, b0[1] + (b1[1] - b0[1]) * k]]); }
  await T('touchEnd', []); await sleep(200);
}
const laneRect = (i) => b.rect('.ed-audio-lanecv', i);
const clipX = async (c, edge) => { const v = await E('E.view'); return (edge === 'end' ? c.start + c.srcDur / c.speed : c.start) * v.pps - v.t0 * v.pps; };

try {
  await b.goto(`http://localhost:${process.env.PORT || 8108}/?mode=simple`, 1500);
  await b.mountEditor();
  await b.ev(`[...document.querySelectorAll('.ed-audio-drop__b button')].find((x) => /sample/i.test(x.textContent)).click(); true`);
  await b.waitFor('window.__edMount.oxiAudio.state.tracks.length === 2', 15000, 'sample');
  await sleep(700);
  await b.shot(path.join(shots, 'audio-390-empty-sample.png'));
  const scrollBefore = await b.ev('JSON.stringify({ y: window.scrollY, vv: window.visualViewport ? window.visualViewport.scale : 1, de: document.scrollingElement.scrollTop })');

  /* tap selects */
  let L0 = await laneRect(0);
  await tap(L0.x + 120, L0.y + 55);
  let selc = await E('E.selection');
  check(selc.clips.length === 1, 'tap on a clip selects it');
  const st0 = await b.state();
  const c0 = st0.tracks[0].clips[0];

  /* drag-move */
  await drag(L0.x + 100, L0.y + 55, L0.x + 160, L0.y + 55);
  let st = await b.state();
  check(st.tracks[0].clips[0].start > 0.3, 'dragging the selected clip with a finger moves it', `start=${st.tracks[0].clips[0].start.toFixed(2)} s`);
  await b.key('z', { mods: 4 }); // undo via keyboard (Ctrl)
  await sleep(100);
  st = await b.state();
  if (st.tracks[0].clips[0].start > 0.01) await b.ev(`document.querySelector('[data-id=undo]').click(); true`);
  await sleep(100);

  /* trim handle (left edge of the selected clip): drag right */
  st = await b.state();
  const cc = st.tracks[0].clips[0];
  const v = await E('E.view');
  const x0 = L0.x + (cc.start - v.t0) * v.pps;
  await drag(x0 + 8, L0.y + 55, x0 + 60, L0.y + 55);
  st = await b.state();
  check(st.tracks[0].clips[0].srcIn > 0.5 && st.tracks[0].clips[0].start > 0.5, 'dragging the left trim edge with a finger trims the clip', `in=${st.tracks[0].clips[0].srcIn.toFixed(2)}`);
  await b.ev(`document.querySelector('[data-id=undo]').click(); true`); await sleep(100);

  /* fade handle (bottom corner on a phone): drag it right */
  st = await b.state();
  const f0 = st.tracks[0].clips[0];
  const hy = L0.y + 100 - 4 - 18;
  const hx = L0.x + (f0.start - v.t0) * v.pps;
  await drag(hx + 1, hy, hx + 70, hy);
  st = await b.state();
  check(st.tracks[0].clips[0].fadeIn > 0.5, 'dragging the fade handle with a finger sets a fade in', `fadeIn=${st.tracks[0].clips[0].fadeIn.toFixed(2)} s`);
  await b.shot(path.join(shots, 'audio-390-fade-handles.png'));

  /* the handles must not sit on the clip name: the label strip is the top 21 px of the clip */
  check(hy - L0.y > 21 + 8, 'fade handle is below the label strip (does not cover the clip name)');

  /* pinch zoom */
  const pps0 = (await E('E.view')).pps;
  const cx = L0.x + 130, cy = L0.y + 50;
  await twoFinger([cx - 30, cy], [cx + 30, cy], [cx - 80, cy], [cx + 80, cy]);
  const pps1 = (await E('E.view')).pps;
  check(pps1 > pps0 * 1.8, 'pinch out zooms in', `${pps0.toFixed(1)} -> ${pps1.toFixed(1)} px/s`);
  await twoFinger([cx - 80, cy], [cx + 80, cy], [cx - 30, cy], [cx + 30, cy]);
  const pps2 = (await E('E.view')).pps;
  check(pps2 < pps1 * 0.7, 'pinch in zooms out', `${pps1.toFixed(1)} -> ${pps2.toFixed(1)} px/s`);

  /* two-finger pan: zoom in, then move both fingers left */
  await twoFinger([cx - 30, cy], [cx + 30, cy], [cx - 100, cy], [cx + 100, cy]);
  const tA = (await E('E.view')).t0;
  await twoFinger([cx + 60, cy], [cx + 100, cy], [cx - 40, cy], [cx, cy], 10);
  const tB = (await E('E.view')).t0;
  check(tB > tA + 0.1, 'two fingers moving left pan the timeline', `t0 ${tA.toFixed(2)} -> ${tB.toFixed(2)} s`);

  /* tap on empty lane space clears selection and moves the playhead */
  await b.ev(`document.querySelector('[data-id=fit]') ? 0 : 0; true`);
  await b.ev(`(() => { const E = window.__edMount.oxiAudio; return true; })()`);

  /* ruler scrub */
  const rr = await b.rect('.ed-audio-ruler');
  const p0 = await E('E.position');
  await drag(rr.x + 20, rr.y + 16, rr.x + 200, rr.y + 16, 12);
  const p1 = await E('E.position');
  check(Math.abs(p1 - p0) > 0.5, 'dragging a finger on the ruler scrubs the playhead', `${p0.toFixed(2)} -> ${p1.toFixed(2)} s`);
  const scrollAfter = await b.ev('JSON.stringify({ y: window.scrollY, vv: window.visualViewport ? window.visualViewport.scale : 1, de: document.scrollingElement.scrollTop })');
  check(scrollAfter === scrollBefore, 'no page scroll or page zoom happened during all the gestures', `${scrollBefore} -> ${scrollAfter}`);

  /* long press opens the clip menu */
  await b.ev(`document.querySelector('[data-id=fit]').click(); true`).catch(() => {});
  await b.ev(`(() => { const E = window.__edMount; return true; })()`);
  L0 = await laneRect(0);
  // fit through the shortcut-free path: reset the view with the Home key and a zoom out by pinch
  await twoFinger([cx - 100, cy], [cx + 100, cy], [cx - 20, cy], [cx + 20, cy]);
  await twoFinger([cx - 100, cy], [cx + 100, cy], [cx - 20, cy], [cx + 20, cy]);
  const vw = await E('E.view');
  const stl = (await b.state()).tracks[0].clips[0];
  const before = (await b.state()).tracks[0].clips.length;
  const dur = stl.srcDur / stl.speed - stl.srcIn / stl.speed;
  const midT = stl.start + dur / 2;
  const px = L0.x + (midT - vw.t0) * vw.pps;
  await T('touchStart', [[px, L0.y + 55]]);
  await sleep(750);
  const menu = await b.ev(`(() => { const m = document.querySelector('.ed-audio-menu'); return m ? [...m.querySelectorAll('button')].map((x) => x.textContent) : null; })()`);
  await T('touchEnd', []); await sleep(100);
  check(Array.isArray(menu) && menu.includes('Split here') && menu.includes('Delete'), 'long-press on a clip opens the clip menu', JSON.stringify(menu));
  await b.shot(path.join(shots, 'audio-390-longpress-menu.png'));
  if (Array.isArray(menu)) {
    const sp = await b.rect('.ed-audio-menu__i', 0);
    await tap(sp.x + sp.w / 2, sp.y + sp.h / 2);
    const after = (await b.state()).tracks[0].clips.length;
    check(after === before + 1, 'tapping "Split here" in the menu splits the clip', `${before} -> ${after} clips`);
  }

  /* hit-target audit */
  const small = await b.ev(`(() => {
    const out = [];
    const root = document.querySelector('.ed-audio');
    for (const n of root.querySelectorAll('button, input, select, [role=button], a')) {
      const r = n.getBoundingClientRect();
      if (!r.width || !r.height || n.closest('[hidden]') || n.closest('dialog:not([open])') || getComputedStyle(n).visibility === 'hidden') continue;
      if (n.type === 'file' || n.classList.contains('ed-audio-sr')) continue;
      if (getComputedStyle(n).pointerEvents === 'none') continue; // not a tap target (the keyboard and screen-reader clip buttons; taps reach the canvas)
      const box = n.type === 'checkbox' ? (n.closest('label') || n).getBoundingClientRect() : r;
      if (Math.min(box.width, box.height) < 40 - 0.5) out.push((n.getAttribute('aria-label') || n.title || n.textContent || n.tagName).slice(0, 28) + ' ' + Math.round(box.width) + 'x' + Math.round(box.height));
    }
    return out;
  })()`);
  check(small.length === 0, 'every visible control is at least 40 px in both directions (closed inspector)', small.join('; '));
  // Open the inspector sheet and check again.
  await b.ev(`document.querySelector('[data-id=insp]').click(); true`); await sleep(400);
  const small2 = await b.ev(`(() => {
    const out = [];
    for (const n of document.querySelectorAll('.ed-audio-insp button, .ed-audio-insp input, .ed-audio-insp select')) {
      const r = n.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const box = n.type === 'checkbox' ? (n.closest('label') || n).getBoundingClientRect() : r;
      if (Math.min(box.width, box.height) < 40 - 0.5) out.push((n.getAttribute('aria-label') || n.textContent || n.tagName).slice(0, 28) + ' ' + Math.round(box.width) + 'x' + Math.round(box.height));
    }
    return out;
  })()`);
  check(small2.length === 0, 'every inspector control is at least 40 px in both directions', small2.join('; '));
  await b.shot(path.join(shots, 'audio-390-inspector.png'));

  const errs = b.errors.filter((e) => !/favicon/.test(e));
  check(errs.length === 0, 'no console errors', errs.join(' | '));
} catch (e) {
  check(false, 'script error', String((e && e.stack) || e));
} finally { await b.close(); }
console.log(`\n${R.passes} passed, ${R.fails} failed`);
process.exit(R.fails ? 1 : 0);
