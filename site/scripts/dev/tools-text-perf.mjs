// 5 MB input per text tool: typing must not freeze, heavy work leaves the main thread.
// Measures, in a real headless Chrome:
//   - the synchronous cost of one keystroke on a 5 MB input (the input handler must only schedule),
//   - the longest main-thread stall while the result is computed (worker tools),
//   - that the result arrives, and that a Web Worker was used where the tool does heavy work.
import { openTool, setValue, wait } from './tools-text-lib.mjs';

const MB = 1024 * 1024;
const words = 'the quick brown fox jumps over the lazy dog while seven wizards quickly box jars of mixed grain'.split(' ');
function prose(n) {
  let s = '', i = 0;
  while (s.length < n) { s += `${words[i % words.length]} ${words[(i * 7 + 3) % words.length]} ${words[(i * 5 + 1) % words.length]}${i % 11 === 10 ? '.\n' : ' '}`; i++; }
  return s.slice(0, n);
}
function json(n) {
  const rows = [];
  let len = 2, i = 0;
  while (len < n) { const r = JSON.stringify({ id: i, name: `item ${i}`, tags: ['a', 'b', i % 5], nested: { x: i * 2, y: `v${i}` }, ok: i % 2 === 0 }); rows.push(r); len += r.length + 1; i++; }
  return `[${rows.join(',')}]`;
}
function csv(n) {
  const rows = ['id,name,score,city'];
  let len = 20, i = 0;
  while (len < n) { const r = `${i},"name ${i}",${(i * 37) % 1000},City${i % 40}`; rows.push(r); len += r.length + 1; i++; }
  return rows.join('\n');
}
const SQL = (n) => { let s = ''; let i = 0; while (s.length < n) { s += `select a, b, c from t${i % 9} where x = ${i} and y in (1,2,3) order by a;\n`; i++; } return s.slice(0, n); };
const CSS = (n) => { let s = ''; let i = 0; while (s.length < n) { s += `.c${i} { color : #ff0000 ; margin : 0 0 0 0 ; /* note ${i} */ }\n`; i++; } return s.slice(0, n); };
const HTML = (n) => { let s = ''; let i = 0; while (s.length < n) { s += `<p>Paragraph <b>${i}</b> with <a href="https://example.com/${i}">a link</a>.</p>\n`; i++; } return s.slice(0, n); };
const MD = (n) => { let s = ''; let i = 0; while (s.length < n) { s += `## Heading ${i}\n\nSome *emphasis* and **strong** text with [a link](https://example.com/${i}).\n\n- item one\n- item two\n\n`; i++; } return s.slice(0, n); };
const B64 = (n) => Buffer.from(prose(Math.floor(n * 0.74))).toString('base64');

// worker: tool is expected to compute in a Web Worker for big input; dom: needs the DOM, so it is debounced instead.
const SPECS = [
  { id: 'json-format', gen: json, worker: true },
  { id: 'json-minify', gen: (n) => JSON.stringify(JSON.parse(json(Math.floor(n / 2.4))), null, 2), worker: true },
  { id: 'json-flatten', gen: json, worker: true },
  { id: 'json-yaml', gen: (n) => json(Math.min(n, 2 * MB)), worker: true },
  { id: 'csv-to-json', gen: csv, worker: true },
  { id: 'csv-clean', gen: csv, worker: true },
  { id: 'csv-stats', gen: csv, worker: true },
  { id: 'word-count', gen: prose, worker: true },
  { id: 'case-convert', gen: prose, worker: true },
  { id: 'slugify', gen: prose, worker: true },
  { id: 'line-tools', gen: prose, worker: true },
  { id: 'text-extract', gen: prose, worker: true },
  { id: 'line-numbers', gen: prose, worker: true },
  { id: 'smart-quotes', gen: prose, worker: true },
  { id: 'fancy-text', gen: prose, worker: true },
  { id: 'text-clean', gen: prose, worker: true },
  { id: 'base64', gen: prose, direct: true },
  { id: 'url-encode', gen: prose, worker: true },
  { id: 'text-encodings', gen: prose, worker: true },
  { id: 'sql-format', gen: SQL, worker: true },
  { id: 'code-minify', gen: CSS, worker: true },
  { id: 'regex-tester', gen: prose, worker: true, pre: (p) => setValue(p, '[data-opt=pattern]', '\\bfox\\b') },
  { id: 'html-entities', gen: HTML, dom: true },
  { id: 'html-to-text', gen: HTML, dom: true },
  { id: 'html-to-md', gen: HTML, dom: true },
  { id: 'md-preview', gen: MD, dom: true },
];

const sig = (p) => p.ev(`(() => { const o = document.querySelector('[data-tx="out"]'); const v = document.querySelector('[data-tx="view"]'); const n = document.querySelector('[data-tx="note"]'); const s = document.querySelector('.sx-status'); return [o ? o.value.length : -1, v ? v.innerText.length : -1, n ? n.innerText : '', s && !s.hidden ? s.innerText : ''].join('|'); })()`);
const busy = (p) => p.ev(`(() => { const s = document.querySelector('.sx-status--busy'); return Boolean(s && !s.hidden); })()`);

export async function perf(T) {
  const p = await T.b.page({ width: 1440, height: 900, theme: 'light' });
  const only = (process.env.PERF_ONLY || '').split(',').filter(Boolean);
  for (const spec of SPECS) {
    if (only.length && !only.includes(spec.id)) continue;
    const e0 = p.errors.length;
    await openTool(p, T.base, spec.id);
    // count Worker constructions
    await p.ev(`(() => { window.__workers = 0; const W = window.Worker; window.Worker = function (...a) { window.__workers++; return new W(...a); }; window.Worker.prototype = W.prototype; })()`);
    const text = spec.gen(5 * MB);
    if (spec.pre) await spec.pre(p);
    const base = await sig(p);
    // 1. put 5 MB into the editor without dispatching and measure what the browser itself costs (layout of the textarea)
    await p.ev(`window.__text = ${JSON.stringify(text)}; 0`);
    const layout = await p.ev(`(async () => {
      const ta = document.querySelector('[data-tx="a"]'); ta.value = window.__text;
      // Chrome lays the textarea out lazily, often after a fixed wait has ended, so wait until the
      // main thread has been quiet for 500 ms (at most 8 s). Otherwise the browser's own layout lands
      // in the stall measured below and is blamed on the tool.
      const gaps = []; let last = performance.now(); const t0 = last; let quietSince = last;
      await new Promise((r) => { const hb = setInterval(() => { const n = performance.now(); const g = n - last; gaps.push(g); last = n; if (g > 100) quietSince = n; if ((n - quietSince > 500 && n - t0 > 700) || n - t0 > 8000) { clearInterval(hb); r(); } }, 15); });
      return Math.max(...gaps); })()`);
    // 2. now dispatch the input event like a paste and watch the main thread
    const res = await p.ev(`(() => {
      const ta = document.querySelector('[data-tx="a"]');
      window.__gaps = []; let last = performance.now();
      window.__hb = setInterval(() => { const n = performance.now(); window.__gaps.push(n - last); last = n; }, 15);
      const t0 = performance.now(); ta.dispatchEvent(new Event('input', { bubbles: true })); return performance.now() - t0; })()`);
    const t0 = Date.now();
    // 2. wait for the result
    let done = false;
    for (let i = 0; i < 400 && !done; i++) {
      await p.sleep(100);
      const s = await sig(p);
      if (s !== base && !(await busy(p)) && Date.now() - t0 > 700) done = true;
    }
    const took = Date.now() - t0;
    const gaps = await p.ev(`(() => { clearInterval(window.__hb); const g = window.__gaps; return Math.max(...g); })()`);
    const workers = await p.ev('window.__workers');
    const s = await sig(p);
    T.ok(`${spec.id}: 5 MB result arrives (${(took / 1000).toFixed(1)} s)`, done && took < 25000 && !/E-[A-Z]+-/.test(s.split('|')[3] || ''), s.slice(0, 200));
    T.ok(`${spec.id}: the input handler only schedules (${res.toFixed(0)} ms)`, res < 250, `${res} ms`);
    if (spec.worker) {
      T.ok(`${spec.id}: computed in a Web Worker`, workers >= 1, `workers=${workers}`);
      T.ok(`${spec.id}: main thread never stalls more than 750 ms (worst ${Math.round(gaps)} ms; browser layout alone ${Math.round(layout)} ms)`, gaps < 750, `${gaps} ms`);
    } else if (spec.direct) {
      T.ok(`${spec.id}: fast enough on the main thread, no stall over 750 ms (worst stall ${Math.round(gaps)} ms)`, gaps < 750, `${gaps} ms`);
    } else {
      T.ok(`${spec.id}: DOM-bound work stays under 3 s of stall (worst ${Math.round(gaps)} ms)`, gaps < 3000, `${gaps} ms`);
    }
    // 3. typing on the big input: each keystroke only costs the handler, not the work
    const keys = await p.ev(`(async () => {
      const ta = document.querySelector('[data-tx="a"]'); const costs = [];
      for (let i = 0; i < 5; i++) { ta.value = ta.value + 'x'; const t = performance.now(); ta.dispatchEvent(new Event('input', { bubbles: true })); costs.push(performance.now() - t); await new Promise((r) => setTimeout(r, 30)); }
      return Math.max(...costs); })()`);
    T.ok(`${spec.id}: a keystroke on 5 MB costs ${keys.toFixed(0)} ms`, keys < 250, `${keys} ms`);
    // 4. clearing the input recovers
    await setValue(p, '[data-tx="a"]', '');
    await wait(p, `!document.querySelector('.sx-status--busy') || document.querySelector('.sx-status--busy').hidden`, 8000);
    await p.sleep(300);
    T.ok(`${spec.id}: clearing the input leaves no busy state`, !(await busy(p)));
    T.ok(`${spec.id}: no console errors`, p.errors.length === e0, p.errors.slice(e0).join(' | ').slice(0, 200));
    await p.ev('window.__text = null; 0');
  }
}
