// Shared helpers for the spreadsheet editor suites (sheet-editor-*.mjs): headless Chrome for Testing over CDP,
// muted, with downloads kept inside its throwaway profile (video-editor-cdp.mjs launch → seedProfile).
// The editor opens through the real shell route, #/t/sheet-editor. Fixtures are generated in code.
import { launch } from './video-editor-cdp.mjs';
export { reporter, sleep } from './video-editor-helpers.mjs';
import { sleep } from './video-editor-helpers.mjs';
export const BASE = process.env.BASE || `http://localhost:${process.env.PORT || 8155}/`;

const IGNORE = [/willReadFrequently/i, /favicon/i, /DevTools/i, /\[log verbose\]/i, /\[debug\]/i, /\[log info\]/i];
/** Launch, open the sheet editor through the shell, and wait for it to be ready. */
const within = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`no answer from the browser after ${ms / 1000} s: ${what}`)), ms))]);
let signalsHooked = false;
export async function openSheet({ width = 1440, height = 900, mobile = false, dark = false, fresh = true, b: reuse = null } = {}) {
  const b = reuse || (await launch({ width, height, mobile, dark }));
  // Ctrl+C, a kill or a closed terminal: exit through process.exit, whose handler kills Chrome and removes its profile
  if (!signalsHooked) { signalsHooked = true; for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(sig, () => process.exit(130)); }
  if (!reuse) {
    b.errors = [];
    b.logs.push = ((orig) => function (...a) { for (const x of a) if (!IGNORE.some((re) => re.test(String(x)))) b.errors.push(String(x).slice(0, 400)); return orig.apply(this, a); })(b.logs.push);
    await b.send('Browser.setDownloadBehavior', { behavior: 'deny' }).catch(() => {});
  }
  if (fresh) {
    await b.send('Page.navigate', { url: BASE + '?mode=simple' });
    await sleep(800);
    await b.ev(`new Promise((res) => { const r = indexedDB.deleteDatabase('oxibench-sheet-editor'); r.onsuccess = r.onerror = r.onblocked = () => res(true); })`);
  }
  await b.send('Page.navigate', { url: BASE + '?mode=simple#/t/sheet-editor' });
  await sleep(150);
  await b.send('Page.reload', {});
  await sleep(300);
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    const ok = await b.ev(`!!(document.querySelector('.sx-editor-mount .ed-sheet[data-ready="true"]') && document.querySelector('.sx-editor-mount').oxiSheet)`).catch(() => false);
    if (ok) break;
    await sleep(100);
    if (Date.now() - t0 > 19900) throw new Error('the sheet editor did not open at ' + BASE + '#/t/sheet-editor');
  }
  await b.ev(`(() => { window.__toasts = []; const T = window.OXI_SHELL && window.OXI_SHELL.toast; if (T && !T.__wrapped) { const w = function (t, k) { window.__toasts.push((k ? k + ': ' : '') + t); return T.apply(this, arguments); }; w.__wrapped = true; window.OXI_SHELL.toast = w; } return true; })()`).catch(() => {});
  const send = (m, p) => within(b.send(m, p), 30000, m);
  const X = (expr) => within(b.ev(`(() => { const X = document.querySelector('.sx-editor-mount').oxiSheet; const C = window.OXI_SHEET_CORE; return (${expr}); })()`), 120000, expr.slice(0, 80));
  const XA = (expr) => within(b.ev(`(async () => { const X = document.querySelector('.sx-editor-mount').oxiSheet; const C = window.OXI_SHEET_CORE; return (${expr}); })()`), 300000, expr.slice(0, 80));
  const waitFor = async (expr, ms = 15000, label = expr) => {
    const t1 = Date.now();
    while (Date.now() - t1 < ms) { try { if (await X(expr)) return true; } catch { /* retry */ } await sleep(80); }
    throw new Error('timed out waiting for: ' + label);
  };
  const MOD = 4; // ⌘ in CDP (meta); the editor treats Ctrl and ⌘ alike
  const KEYCODES = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34, F2: 113, ' ': 32 };
  const key = async (k, mods = 0) => {
    const single = k.length === 1;
    const code = single ? (/[a-z]/i.test(k) ? 'Key' + k.toUpperCase() : /\d/.test(k) ? 'Digit' + k : k === ' ' ? 'Space' : k === '/' ? 'Slash' : k === '=' ? 'Equal' : '') : k;
    const vk = KEYCODES[k] || (single && /[a-z0-9]/i.test(k) ? k.toUpperCase().charCodeAt(0) : 0); // never a punctuation char's code: '(' is 40, ArrowDown
    const text = single && !(mods & (2 | 4)) ? k : k === 'Enter' && !(mods & (2 | 4)) ? '\r' : undefined;
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, text, unmodifiedText: text, modifiers: mods });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: mods });
  };
  const type = async (s) => { for (const ch of s) { if (ch === '\n') await key('Enter'); else await key(ch); } };
  const click = async (x, y, { count = 1, mods = 0, button = 'left' } = {}) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers: mods });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button, clickCount: count, modifiers: mods });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button, clickCount: count, modifiers: mods });
  };
  const drag = async (x0, y0, x1, y1, steps = 8) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1 });
    for (let i = 1; i <= steps; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1 });
  };
  const tap = async (x, y) => {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  /** Centre of a cell in page coordinates (the cell must be on screen). */
  const cellXY = (ref) => X(`X.cellCenter(${JSON.stringify(ref)})`);
  /** Put a file into the editor's file input (bytes as a base64 string). */
  const openBytes = (name, b64, type = '') => XA(`(async () => { const bin = atob(${JSON.stringify(b64)}); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); await X.openFile(new File([u], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} })); return true; })()`);
  const done = () => { try { b.close(); } catch { /* ignore */ } };
  return { ...b, b, X, XA, waitFor, key, type, click, drag, tap, cellXY, openBytes, MOD, done };
}
