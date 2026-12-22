// Shared by the PDF editor tests: starts Chrome, opens the site, mounts the editor full-viewport with a stand-in ctx.
import { launch } from './pdf-editor-cdp.mjs';
export const BASE = process.env.BASE || 'http://localhost:8104/';

export async function startEditor(opts = {}) {
  const b = await launch(opts);
  await b.goto(BASE + '?mode=simple');
  await b.until('(window.OXI_TOOL_CODE && OXI_TOOL_CODE("pdf"), window.OXI_PDF_LIB) && window.OXI_LOAD_EDITOR && window.OXI_WASM_BRIDGE', 20000);
  if (opts.scheme) await b.ev(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(opts.scheme)})`);
  if (opts.clearDb) await b.ev(`new Promise(r=>{const q=indexedDB.deleteDatabase('oxibench-pdf-editor'); q.onsuccess=q.onerror=q.onblocked=()=>r(1)})`);
  await b.ev(`(async()=>{
    window.__dl = []; window.__toasts = [];
    const m = document.createElement('div'); m.id = 'ed-test-mount';
    m.style.cssText = 'position:fixed;inset:0;z-index:9999;background:var(--bg-canvas);--nav-h:0px';
    document.body.append(m);
    window.__cleanups = [];
    const ctx = { file: null, tool: { kind: 'editor:pdf' }, toast: (t) => window.__toasts.push(t), download: (blob, name) => { window.__dl.push({ name, blob }); }, onCleanup: (f) => window.__cleanups.push(f), back: () => { window.__backed = true; } };
    ${opts.file ? `ctx.file = new File([new Uint8Array(${JSON.stringify(opts.file)})], 'given.pdf', {type:'application/pdf'});` : ''}
    const open = await OXI_LOAD_EDITOR('pdf');
    window.__ed = open(m, ctx);
  })()`);
  await b.until(`document.querySelector('.ed-pdf')`, 10000);
  return b;
}

export const q = (sel) => `document.querySelector(${JSON.stringify(sel)})`;
export async function rect(b, sel, i = 0) {
  return JSON.parse(await b.ev(`(()=>{const e=document.querySelectorAll(${JSON.stringify(sel)})[${i}];if(!e)return 'null';const r=e.getBoundingClientRect();return JSON.stringify({x:r.x,y:r.y,w:r.width,h:r.height,cx:r.x+r.width/2,cy:r.y+r.height/2})})()`));
}
export async function clickSel(b, sel, i = 0) { const r = await rect(b, sel, i); if (!r) throw new Error('no element ' + sel); await b.click(r.cx, r.cy); return r; }
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
