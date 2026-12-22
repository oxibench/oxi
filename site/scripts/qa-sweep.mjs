#!/usr/bin/env node
// Cross-cutting QA sweep of the Oxibench web app (Simple mode), in headless Chrome for Testing.
//
//   node site/scripts/qa-sweep.mjs                       # everything
//   node site/scripts/qa-sweep.mjs --only pdf-merge,qr-code --skip samples,flows
//   node site/scripts/qa-sweep.mjs --configs 1440-light,390-dark --sheets /tmp/qa-sheets --keep
//
// Serves site/ with serve.mjs on PORT (default 8131) unless BASE points at a running server.
// Phases (each can be skipped with --skip <name>):
//   layout   every catalog tool (150, editors included) at 1440, 1024, 768, 390 and 320 px, light
//            and dark: frame (header, breadcrumb or back, input → options → output order, rail at a
//            ≥ 860 px workbench, at most one primary action, no legacy .sx-panel, no horizontal
//            overflow), the layout archetype (process / inspect / live / generate, DESIGN.md §3: where
//            the drop zone, primary action and output are, panels full width of their column, rail
//            320/340 px, one heading, label and control style), visibility (clipped or overlapping text, cut button labels, the bottom bar
//            covering the end of the page), accessibility (WCAG AA contrast, 40 px touch targets on
//            coarse pointers, an accessible name on every control) and console errors / warnings.
//            Writes one labelled contact sheet per width and theme (--sheets DIR, default a temp dir).
//   samples  "Try a sample" on every tool that takes files, then the primary action; the tool must
//            produce a result without an error (engine tools: capped, module download allowed).
//            Then the archetype check again with the file in (arch-loaded): results in the output column.
//   routes   every #/t/<id> deep link, and Back returns to the page the tool was opened from.
//   search   shell/formats.js search() on the real catalog: top result of ~100 queries (both directions of
//            conversions, verbs, plurals, typos, other languages), no filler, no command-line-only tools
//   flows    home drop → Convert to chip → result → Use in… → result; favourites; recent; command
//            palette (20 queries, expected tool in the top 3); keyboard-only use of 5 tools; unknown
//            route and tool id; reload on a tool route; a 50 MB file on a size-limited tool;
//            prefers-reduced-motion.
// Exit code 0 only when every check passes. Chrome runs with --mute-audio; its profile is removed.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { launch } from './qa-cdp.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.resolve(here, '..');
const argv = process.argv.slice(2);
const arg = (name, def = null) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : def; };
const flag = (name) => argv.includes(`--${name}`);
const only = arg('only') ? new Set(arg('only').split(',')) : null;
const skip = new Set((arg('skip') || '').split(',').filter(Boolean));
const jobs = Math.max(1, Number(arg('jobs', '3')));
const sheetDir = path.resolve(arg('sheets') || path.join(os.tmpdir(), `oxi-qa-sheets-${process.pid}`));
const keepThumbs = flag('keep');
const verbose = flag('verbose');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------ catalog (read the same file the app loads) */
const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(site, 'simple-catalog.js'), 'utf8'), sandbox);
const ALL_TOOLS = sandbox.window.OXI_TOOLS;
const TOOLS = ALL_TOOLS.filter((t) => !only || only.has(t.id));
const isEditor = (t) => t.layout === 'editor';
const isEngine = (t) => /^(wasm|ml|convert):/.test(t.kind);

const WIDTHS = [
  { w: 1440, h: 900, mobile: false },
  { w: 1024, h: 768, mobile: false },
  { w: 768, h: 1024, mobile: true },
  { w: 390, h: 844, mobile: true },
  { w: 320, h: 640, mobile: true },
];
let CONFIGS = [];
for (const W of WIDTHS) for (const theme of ['light', 'dark']) CONFIGS.push({ ...W, theme, key: `${W.w}-${theme}` });
if (arg('configs')) { const want = new Set(arg('configs').split(',')); CONFIGS = CONFIGS.filter((c) => want.has(c.key)); }

/* ------------------------------------------------ results */
const results = []; // { phase, id, cfg, ok, msg }
const record = (phase, id, cfg, ok, msg = '') => {
  results.push({ phase, id, cfg, ok, msg });
  if (!ok || verbose) console.log(`${ok ? 'PASS' : 'FAIL'} ${phase} ${id}${cfg ? ` @${cfg}` : ''}${msg ? `: ${msg}` : ''}`);
};

// Console lines that are not the app's fault (none yet; add a regex with a reason when one appears).
const CONSOLE_IGNORE = [
  /Download is disallowed/, // Browser.setDownloadBehavior: deny (the sweep blocks real downloads)
];
const consoleSince = (p, i0) => p.log.slice(i0).filter((l) => !CONSOLE_IGNORE.some((re) => re.test(l.text)));

const AUDIT = fs.readFileSync(path.join(here, 'qa-audit.js'), 'utf8').replace(/^\/\*[\s\S]*?\*\/\s*/, '').trim();

/* ------------------------------------------------ server */
let server = null;
const port = Number(process.env.PORT || 8131);
let base = process.env.BASE || '';
if (!base) {
  base = `http://localhost:${port}/`;
  server = spawn(process.execPath, [path.join(here, 'serve.mjs')], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => server.stdout.once('data', r));
}
if (!base.endsWith('/')) base += '/';
const APP = `${base}?mode=simple`;

const browser = await launch();
const cleanup = async () => { await browser.close(); if (server) server.kill(); };
process.on('SIGINT', async () => { await cleanup(); process.exit(130); });
process.on('uncaughtException', async (e) => { console.log(`FAIL qa-sweep crashed: ${e && e.stack || e}`); await cleanup(); process.exit(1); });
process.on('unhandledRejection', async (e) => { console.log(`FAIL qa-sweep crashed: ${e && e.stack || e}`); await cleanup(); process.exit(1); });

async function pool(items, n, fn) {
  const q = items.slice();
  await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { while (q.length) await fn(q.shift()); }));
}

async function openApp(p, hash = '#/') {
  await p.go(`${APP}${hash}`, 200);
  await p.waitFor('document.documentElement.classList.contains("sx-ready") && !!window.OXI_SHELL', 15000);
}

/** Navigate in-app to a tool and wait until it has rendered. */
async function showTool(p, t, viaHash = true) {
  if (viaHash) await p.ev(`location.hash = ${JSON.stringify(`#/t/${t.id}`)}`);
  if (isEditor(t)) {
    await p.waitFor('(() => { const m = document.querySelector("#sx-tool:not([hidden]) .sx-editor-mount"); return m && m.children.length && m.querySelector("button"); })()', 12000);
    await sleep(900);
  } else {
    await p.waitFor(`(() => { const h = document.querySelector("#sx-tool:not([hidden]) .sx-th h1"); return h && h.textContent.includes(${JSON.stringify(t.name)}); })()`, 8000);
    await p.ev('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await sleep(250);
  }
  await settle(p);
}

/** Wait (up to 1.5 s) for finite CSS animations and transitions, so colours are measured at rest. */
const settle = (p) => p.ev(`Promise.race([
  Promise.all(document.getAnimations().filter((a) => { const t = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : null; return t && t.iterations !== Infinity && t.endTime !== Infinity; }).map((a) => a.finished.catch(() => {}))),
  new Promise((r) => setTimeout(r, 1500)),
])`).catch(() => {});

// Let entrance animations (results fading in, toasts) finish before measuring: the audit multiplies
// text colour by ancestor opacity, so a row caught mid-fade reads as low contrast. Endless animations
// (spinners) are skipped; the wait is capped.
const SETTLE = `Promise.race([
  Promise.all(document.getAnimations().filter((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming?.().endTime)).map((a) => a.finished.catch(() => {}))),
  new Promise((r) => setTimeout(r, 1200)),
])`;

/* ================================================= phase 1: layout at every width and theme */
const archOf = new Map(); // tool id → layout archetype as the page declared it (data-arch)
async function layoutPhase() {
  const thumbs = path.join(sheetDir, 'thumbs');
  await pool(CONFIGS, jobs, async (cfg) => {
    const p = await browser.page({ width: cfg.w, height: cfg.h, mobile: cfg.mobile, theme: cfg.theme });
    await openApp(p);
    const coarse = await p.ev('matchMedia("(pointer: coarse)").matches');
    if (coarse !== cfg.mobile) record('layout', 'pointer', cfg.key, false, `pointer: coarse is ${coarse}, expected ${cfg.mobile}`);
    const names = cfg.key === '1440-light' || cfg.key === '390-dark';
    let i = 0;
    for (const t of TOOLS) {
      i++;
      const i0 = p.log.length;
      try {
        await p.ev('document.querySelectorAll(".sx-toasts > *, .sx-toast").forEach((e) => e.remove()); window.scrollTo({ top: 0, behavior: "instant" })');
        await showTool(p, t);
        await p.ev(SETTLE).catch(() => {});
        const r = await p.ev(`(${AUDIT})(${JSON.stringify({ coarse, editor: isEditor(t) })})`);
        const fr = r.frame, vis = r.visibility, a11y = [...r.a11y];
        archOf.set(t.id, isEditor(t) ? 'editor' : r.info.arch || '?');
        if (names) {
          const un = await p.unnamed('#sx-tool');
          for (const u of un.slice(0, 6)) a11y.push(`no accessible name: ${u.role} ${u.desc}`);
        }
        record('frame', t.id, cfg.key, !fr.length, fr.join(' | '));
        record('visibility', t.id, cfg.key, !vis.length, vis.join(' | '));
        record('a11y', t.id, cfg.key, !a11y.length, a11y.join(' | '));
        await sleep(60);
        const con = consoleSince(p, i0);
        record('console', t.id, cfg.key, !con.length, con.map((l) => `[${l.level}] ${l.text}`).join(' | '));
        await p.ev('window.scrollTo({ top: 0, behavior: "instant" })');
        await p.shot(path.join(thumbs, cfg.key, `${String(i).padStart(3, '0')}-${t.id}.jpg`), { scale: cfg.w >= 1024 ? 0.2 : 0.4, maxH: Math.round(cfg.h * (cfg.w >= 1024 ? 1 : 1.25)), format: 'jpeg', quality: 60 });
      } catch (err) {
        record('frame', t.id, cfg.key, false, `crashed: ${err.message}`);
        await openApp(p).catch(() => {});
      }
    }
    await p.close();
    console.log(`layout ${cfg.key}: ${TOOLS.length} tools checked`);
  });
  await contactSheets(thumbs);
}

async function contactSheets(thumbs) {
  if (!fs.existsSync(thumbs)) return;
  const p = await browser.page({ width: 2000, height: 1200, theme: 'light' });
  for (const cfg of CONFIGS) {
    const dir = path.join(thumbs, cfg.key);
    if (!fs.existsSync(dir)) continue;
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).sort();
    const cols = cfg.w >= 1024 ? 7 : cfg.w >= 768 ? 10 : 13;
    const html = `<!doctype html><meta charset="utf-8"><style>
      body{margin:0;padding:16px;background:#e9e9ee;font:12px/1.3 -apple-system,system-ui,sans-serif;color:#111}
      h1{font-size:18px;margin:0 0 12px}
      .g{display:grid;grid-template-columns:repeat(${cols},1fr);gap:10px}
      figure{margin:0;background:#fff;border:1px solid #ccc;border-radius:4px;overflow:hidden}
      img{display:block;width:100%;height:auto;max-height:${cfg.w >= 768 ? 420 : 640}px;object-fit:cover;object-position:top}
      figcaption{padding:3px 5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    </style><h1>Oxibench QA · ${cfg.key} · ${files.length} tools</h1><div class="g">${files.map((f) => `<figure><img src="${path.join(dir, f)}"><figcaption>${f.replace(/\.jpg$/, '')}</figcaption></figure>`).join('')}</div>`;
    const htmlFile = path.join(sheetDir, `sheet-${cfg.key}.html`);
    fs.writeFileSync(htmlFile, html);
    await p.go(`file://${htmlFile}`, 300);
    await p.waitFor('[...document.images].every((i) => i.complete)', 20000);
    await p.shot(path.join(sheetDir, `sheet-${cfg.key}.jpg`), { format: 'jpeg', quality: 80 });
    fs.rmSync(htmlFile);
  }
  await p.close();
  if (!keepThumbs) fs.rmSync(thumbs, { recursive: true, force: true });
  console.log(`contact sheets: ${sheetDir}`);
}

/* ================================================= phase 2: "Try a sample" → result */
const RESULT_STATE = `(() => {
  const tool = document.querySelector('#sx-tool:not([hidden])');
  if (!tool) return { state: 'none' };
  const vis = (e) => e && !e.closest('[hidden]') && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
  const err = [...tool.querySelectorAll('.sx-status--err, .sx-msg--err, [role=alert]')].filter(vis).map((e) => e.textContent.trim()).filter(Boolean);
  const busy = [...tool.querySelectorAll('.sx-act.is-busy, .sx-status--busy')].some(vis);
  const res = [...tool.querySelectorAll('.sx-res__item')].filter(vis).length;
  const ok = [...tool.querySelectorAll('.sx-status--ok')].some(vis);
  const outs = [...tool.querySelectorAll('.sx-wb__out > .sx-sec')].filter(vis).filter((s) => s.textContent.trim() || s.querySelector('img, canvas, svg, video, audio, textarea, table')).length;
  const act = [...tool.querySelectorAll('.sx-act--rail, .sx-wb__act .btn--primary')].find(vis) || [...tool.querySelectorAll('.sx-act--bar')].find((b) => b.isConnected) || null;
  return { state: 'ok', err, busy, res, ok, outs, act: act ? { disabled: act.disabled, label: act.textContent.trim() } : null };
})()`;

/* What a user types before running tools that need more than a file (a password, a cut point,
 * a page to keep, a target format). Each runs in the page after the sample has loaded. */
const FILL = `window.__qaFill = (els, v) => { for (const i of els) { if (!i || !i.getClientRects().length) continue; i.focus(); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); } return els.length; };
window.__qaField = (re) => { const f = [...document.querySelectorAll('#sx-tool .sx-wb__opts .sx-field, #sx-tool .sx-wb__opts label')].find((l) => re.test(l.textContent.trim())); return f ? f.querySelector('input, select, textarea') : null; };`;
const PW = `__qaFill([...document.querySelectorAll('#sx-tool input[type=password]')], 'qa-Sweep-1')`;
const PREP = {
  'pdf-protect': PW,
  'pdf-unlock': PW,
  'file-encrypt': PW,
  'age-encrypt': PW,
  'pdf-split': `document.querySelector('#sx-tool .pt-grid .pt-page')?.click()`,
  // video-trim: its sample fills Start 1 and End 2.5 itself (sampleValues), so nothing to fill.
  'audio-trim': `__qaFill([__qaField(/^End/)], '0.5')`,
  'audio-tags': `__qaFill([__qaField(/^Title/)], 'QA sweep')`,
  'convert-any': `document.querySelector('#sx-tool .cv-target')?.click()`,
};

async function samplePhase() {
  const list = TOOLS.slice();
  await pool(list, jobs, async (t) => {
    const p = await browser.page({ width: 1440, height: 900, theme: 'light' });
    const i0 = p.log.length;
    const cap = isEngine(t) ? 120000 : 30000;
    try {
      await openApp(p, `#/t/${t.id}`);
      await showTool(p, t, false);
      if (isEditor(t)) {
        const clicked = await p.ev(`(() => { const b = [...document.querySelectorAll('.sx-editor-mount button')].find((b) => /Try a sample/i.test(b.textContent) && b.getClientRects().length); if (b) b.click(); return !!b; })()`);
        if (!clicked) { record('sample', t.id, null, false, 'editor has no visible "Try a sample"'); return; }
        const loaded = await p.waitFor(`!([...document.querySelectorAll('.sx-editor-mount button')].some((b) => /Try a sample/i.test(b.textContent) && b.getClientRects().length))`, 30000, 250);
        await sleep(1500);
        const con = consoleSince(p, i0);
        record('sample', t.id, null, Boolean(loaded) && !con.length, [loaded ? '' : 'sample did not open', ...con.map((l) => `[${l.level}] ${l.text}`)].filter(Boolean).join(' | '));
        return;
      }
      const has = await p.ev(`(() => { const b = [...document.querySelectorAll('#sx-tool .sx-file__sample')].find((b) => b.getClientRects().length); if (b) { b.scrollIntoView({ block: 'center' }); b.click(); } return !!b; })()`);
      if (!has) {
        // Tools without a file input (generators, live text tools) — nothing to sample.
        const takesFiles = await p.ev('!!document.querySelector("#sx-tool .sx-file")');
        if (takesFiles) record('sample', t.id, null, false, 'drop zone without "Try a sample"');
        else record('sample', t.id, null, true, 'no file input');
        return;
      }
      // The file is taken; wait for the tool to settle (decode, previews, auto-runs).
      await sleep(800);
      if (PREP[t.id]) {
        await p.waitFor('!document.querySelector("#sx-tool .sx-act.is-busy, #sx-tool .sx-status--busy")', 20000, 200);
        await p.ev(FILL);
        await p.ev(PREP[t.id]);
        await sleep(600);
      }
      let s = await p.ev(RESULT_STATE);
      const t0 = Date.now();
      while (s.busy && Date.now() - t0 < cap) { await sleep(300); s = await p.ev(RESULT_STATE); }
      if (s.act && !s.res && !s.err.length) {
        // Wait for it to become enabled, then run it (it may also already have auto-run).
        const t1 = Date.now();
        while (s.act && s.act.disabled && !s.err.length && Date.now() - t1 < 20000) { await sleep(250); s = await p.ev(RESULT_STATE); }
        if (s.act && !s.act.disabled) {
          await p.ev(`(() => { const vis = (e) => e && !e.closest('[hidden]') && e.getClientRects().length; const b = [...document.querySelectorAll('#sx-tool .sx-act--rail, #sx-tool .sx-wb__act .btn--primary')].find(vis); if (b) b.click(); })()`);
          await sleep(500);
          s = await p.ev(RESULT_STATE);
          const t2 = Date.now();
          while ((s.busy || (!s.res && !s.ok && !s.err.length)) && Date.now() - t2 < cap) { await sleep(400); s = await p.ev(RESULT_STATE); }
        }
      } else {
        const t2 = Date.now();
        while (!s.res && !s.ok && !s.outs && !s.err.length && Date.now() - t2 < 8000) { await sleep(300); s = await p.ev(RESULT_STATE); }
      }
      await sleep(200);
      const con = consoleSince(p, i0).filter((l) => l.level === 'error' || !/preload|was preloaded/i.test(l.text));
      // ML tools run local model files the user adds once; the sweep does not install them
      // (test-engine.mjs does, from the oxi model directory, and checks the real output).
      const needsModel = t.kind.startsWith('ml:') && s.act && s.act.disabled && await p.ev('/Not installed/.test(document.querySelector("#sx-tool").textContent)');
      if (needsModel && !s.err.length && !con.length) { record('sample', t.id, null, true, 'SKIP: needs local model files (covered by test-engine)'); return; }
      const produced = s.res > 0 || s.ok || (!s.act && s.outs > 0);
      const why = [];
      if (s.err.length) why.push(`error shown: ${s.err.join(' / ').slice(0, 200)}`);
      if (!produced && !s.err.length) why.push(`no result${s.busy ? ' (still busy at the cap)' : ''}${s.act ? ` (action "${s.act.label}" ${s.act.disabled ? 'disabled' : 'enabled'})` : ''}`);
      for (const l of con) why.push(`[${l.level}] ${l.text}`);
      record('sample', t.id, null, produced && !s.err.length && !con.length, why.join(' | ') || `${s.res} result(s)`);
      // With the sample in and its result shown, the page still follows its archetype, and every
      // result row sits in the output column (never in the input or the rail).
      await p.ev(SETTLE).catch(() => {});
      const fr = await p.ev(`(${AUDIT})({ coarse: false, loaded: true })`);
      const stray = await p.ev(`[...document.querySelectorAll('#sx-tool .sx-res__item')].filter((e) => !e.closest('.sx-wb__out')).length`);
      const archFr = fr.frame.filter((m) => /^archetype /.test(m));
      if (stray) archFr.push(`${stray} result row(s) outside the output column`);
      record('arch-loaded', t.id, null, !archFr.length, archFr.join(' | '));
    } catch (err) {
      record('sample', t.id, null, false, `crashed: ${err.message}`);
    } finally {
      await p.close();
    }
  });
}

/* ================================================= phase 3: routes and back */
async function routesPhase() {
  const p = await browser.page({ width: 1440, height: 900, theme: 'light' });
  await openApp(p);
  for (const t of TOOLS) {
    const i0 = p.log.length;
    const from = [`#/c/${t.cat}`, '#/tools', '#/search/' + encodeURIComponent(t.name.split(' ')[0].toLowerCase())][t.id.length % 3];
    try {
      await p.ev(`location.hash = ${JSON.stringify(from)}`);
      await p.waitFor('!document.querySelector("#sx-list").hidden', 5000);
      await sleep(150);
      // Open it the way a user does: a click on its card when the list shows it, else the hash.
      const viaCard = await p.ev(`(() => { const a = document.querySelector('#sx-list a[href="#/t/${t.id}"]'); if (a) { a.click(); return true; } location.hash = '#/t/${t.id}'; return false; })()`);
      await showTool(p, t, false);
      const shownOk = await p.ev(isEditor(t) ? '!!document.querySelector("#sx-tool:not([hidden]) .sx-editor-mount")' : `document.querySelector("#sx-tool:not([hidden]) h1")?.textContent.includes(${JSON.stringify(t.name)})`);
      const hashOk = (await p.ev('location.hash')) === `#/t/${t.id}`;
      await p.ev('history.back()');
      await p.waitFor(`location.hash === ${JSON.stringify(from)} && !document.querySelector("#sx-list").hidden`, 5000);
      const back = await p.ev('location.hash');
      const listShown = await p.ev('!document.querySelector("#sx-list").hidden && document.querySelector("#sx-tool").hidden');
      const con = consoleSince(p, i0);
      const ok = shownOk && hashOk && back === from && listShown && !con.length;
      record('route', t.id, null, ok, ok ? `${viaCard ? 'card' : 'hash'} from ${from}` : `shown=${shownOk} hash=${hashOk} back=${back} (expected ${from}) list=${listShown} ${con.map((l) => l.text).join(' | ')}`);
    } catch (err) {
      record('route', t.id, null, false, `crashed: ${err.message}`);
      await openApp(p).catch(() => {});
    }
  }
  await p.close();
}

/* ================================================= phase 4: cross-cutting flows */
const flowsDef = [];
const flow = (name, fn) => flowsDef.push({ name, fn });

/** Put files into the page: `files` is [{ name, type, b64 | text | size }]. Returns a JS expression for File[]. */
const filesExpr = (files) => `[${files.map((f) => `new File([${f.text != null ? JSON.stringify(f.text) : f.size ? `new Uint8Array(${f.size}).fill(${f.fill ?? 32})` : `Uint8Array.from(atob(${JSON.stringify(f.b64)}), (c) => c.charCodeAt(0))`}], ${JSON.stringify(f.name)}, { type: ${JSON.stringify(f.type || '')} })`).join(',')}]`;
const dropExpr = (target, files) => `(() => { const dt = new DataTransfer(); for (const f of ${filesExpr(files)}) dt.items.add(f); const t = ${target}; for (const type of ['dragenter', 'dragover', 'drop']) t.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt })); return true; })()`;
const PNG_2x2 = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==';

flow('home drop → Convert to → result → Use in… → result', async (p) => {
  await openApp(p);
  // A real 64×48 PNG made by the page's canvas.
  await p.ev(`(async () => { const c = document.createElement('canvas'); c.width = 64; c.height = 48; const g = c.getContext('2d'); g.fillStyle = '#3a7'; g.fillRect(0, 0, 64, 48); g.fillStyle = '#e33'; g.fillRect(8, 8, 20, 20); const b = await new Promise((r) => c.toBlob(r, 'image/png')); window.__png = new File([b], 'flow-photo.png', { type: 'image/png' }); })()`);
  await p.ev(`(() => { const dt = new DataTransfer(); dt.items.add(window.__png); const t = document.querySelector('#sx-drop'); for (const type of ['dragenter','dragover','drop']) t.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt })); })()`);
  const chips = await p.waitFor('(() => { const a = [...document.querySelectorAll("#sx-result .sx-cchip")].map((b) => b.textContent.trim()); return a.length ? a : null; })()', 30000, 250);
  if (!chips || !chips.length) return 'no "Convert to" chips on the home file card';
  const jpg = await p.ev(`(() => { const b = [...document.querySelectorAll('#sx-result .sx-cchip')].find((b) => /^JPE?G/i.test(b.textContent.trim())) || document.querySelector('#sx-result .sx-cchip'); const t = b.textContent.trim(); b.click(); return t; })()`);
  const conv = await p.waitFor('location.hash.startsWith("#/t/convert-any")', 8000);
  if (!conv) return `chip "${jpg}" did not open Convert anything (hash ${await p.ev('location.hash')})`;
  // Run it if it does not start by itself.
  await sleep(1500);
  await p.ev(`(() => { const b = [...document.querySelectorAll('#sx-tool .sx-act--rail')].find((b) => b.getClientRects().length && !b.disabled); if (b && !document.querySelector('#sx-tool .sx-res__item')) b.click(); })()`);
  const r1 = await p.waitFor('(() => { const a = [...document.querySelectorAll("#sx-tool .sx-res__item .sx-res__name, #sx-tool .cv-res .cv-res__name")].map((e) => e.textContent); return a.length ? a : null; })()', 120000, 300);
  if (!r1 || !r1.length) return `no converter result (${await p.ev('[...document.querySelectorAll("#sx-tool .sx-status, #sx-tool .sx-msg--err")].map((e) => e.textContent).join(" / ")')})`;
  if (!await p.ev('!!document.querySelector("#sx-tool .sx-usein")')) return 'converter result has no "Use in…"';
  await p.ev('document.querySelector("#sx-tool .sx-usein").click()');
  const items = await p.waitFor('(() => { const m = document.querySelector(".sx-menu"); const it = m && [...m.querySelectorAll(".sx-menu__item")].map((e) => e.textContent.trim()); return it && it.length ? it : null; })()', 10000, 200);
  if (!items) return '"Use in…" menu did not list tools';
  const target = await p.ev(`(() => { const its = [...document.querySelectorAll('.sx-menu .sx-menu__item')]; const b = its.find((e) => /Resize image/.test(e.textContent)) || its.find((e) => /Rotate|Compress image|Convert image/.test(e.textContent)); if (!b) return null; const t = b.textContent.trim(); b.click(); return t; })()`);
  if (!target) return `"Use in…" offered no image tool: ${items.join(', ')}`;
  await p.waitFor('location.hash.startsWith("#/t/image-")', 5000);
  await sleep(1500);
  const fileIn = await p.ev('document.querySelector("#sx-tool").textContent.includes(".jpg") || document.querySelector("#sx-tool").textContent.includes(".jpeg")');
  await p.ev(`(() => { const b = [...document.querySelectorAll('#sx-tool .sx-act--rail')].find((b) => b.getClientRects().length && !b.disabled); if (b) b.click(); })()`);
  const r2 = await p.waitFor('document.querySelectorAll("#sx-tool .sx-res__item").length', 30000, 300);
  if (!r2) return `${target}: no result after Use in… (file shown: ${fileIn})`;
  return null;
});

flow('favorite / unfavorite', async (p) => {
  await openApp(p, '#/t/pdf-merge');
  await showTool(p, ALL_TOOLS.find((t) => t.id === 'pdf-merge'), false);
  await p.ev('localStorage.removeItem("oxi-favs")');
  await p.ev('document.querySelector(".sx-th [data-star]").click()');
  const on = await p.ev('document.querySelector(".sx-th [data-star]").getAttribute("aria-pressed")');
  const stored = await p.ev('localStorage.getItem("oxi-favs") || ""');
  await p.ev('location.hash = "#/favorites"');
  await p.waitFor('!document.querySelector("#sx-list").hidden', 4000);
  const listed = await p.ev('!!document.querySelector("#sx-list a[href=\'#/t/pdf-merge\']")');
  const side = await p.ev('!!document.querySelector(".sx-side a[href=\'#/t/pdf-merge\'], .sx-side [data-view=\'fav\']")');
  // Unfavourite from the card's star in the Favorites list.
  await p.ev('document.querySelector("#sx-list [data-star=\'pdf-merge\']").click()');
  await sleep(400);
  const gone = await p.ev('!JSON.parse(localStorage.getItem("oxi-favs") || "[]").includes("pdf-merge")');
  const undo = await p.ev('[...document.querySelectorAll(".sx-toast button, .sx-toasts button")].some((b) => /Undo/i.test(b.textContent))');
  // F on a tool page toggles too.
  await p.ev('location.hash = "#/t/qr-code"'); await sleep(500);
  await p.key('f', { code: 70, text: 'f' }); await sleep(200);
  const viaKey = await p.ev('JSON.parse(localStorage.getItem("oxi-favs") || "[]").includes("qr-code")');
  await p.key('f', { code: 70, text: 'f' }); await sleep(200);
  const viaKeyOff = await p.ev('!JSON.parse(localStorage.getItem("oxi-favs") || "[]").includes("qr-code")');
  const bad = [];
  if (on !== 'true') bad.push('star not pressed');
  if (!stored.includes('pdf-merge')) bad.push('not stored');
  if (!listed) bad.push('not on Favorites');
  if (!side) bad.push('no favourites entry in the sidebar');
  if (!gone) bad.push('unfavourite did not remove it');
  if (!undo) bad.push('no Undo after unfavourite');
  if (!viaKey || !viaKeyOff) bad.push('F key did not toggle');
  return bad.join(', ') || null;
});

flow('recent', async (p) => {
  await openApp(p);
  await p.ev('localStorage.removeItem("oxi-recent")');
  for (const id of ['image-resize', 'json-format', 'pdf-split']) { await p.ev(`location.hash = "#/t/${id}"`); await sleep(400); }
  await p.ev('location.hash = "#/recent"');
  await p.waitFor('!document.querySelector("#sx-list").hidden', 4000);
  const order = await p.ev('[...document.querySelectorAll("#sx-grid a[href^=\'#/t/\']")].map((a) => a.getAttribute("href").slice(4))');
  const want = ['pdf-split', 'json-format', 'image-resize'];
  const top = order.filter((x, i) => order.indexOf(x) === i).slice(0, 3);
  if (JSON.stringify(top) !== JSON.stringify(want)) return `Recent order ${JSON.stringify(top)}, expected ${JSON.stringify(want)}`;
  // survives a reload, shows on home ("Jump back in")
  await p.reload(600);
  await p.waitFor('document.documentElement.classList.contains("sx-ready")', 8000);
  const still = await p.ev('[...document.querySelectorAll("#sx-grid a[href^=\'#/t/\']")].length');
  if (!still) return 'Recent empty after reload';
  await p.ev('location.hash = "#/"'); await sleep(500);
  const home = await p.ev('!!document.querySelector("#sx-home a[href=\'#/t/pdf-split\']")');
  if (!home) return 'home does not offer the recent tool';
  const clear = await p.ev('(() => { location.hash = "#/recent"; return true; })()');
  await sleep(500);
  const cleared = await p.ev('(() => { const b = [...document.querySelectorAll("#sx-list button")].find((b) => /Clear history/i.test(b.textContent)); if (!b) return "no Clear history button"; b.click(); return ""; })()');
  await sleep(400);
  if (cleared) return cleared;
  const left = await p.ev('document.querySelectorAll("#sx-grid a[href^=\'#/t/\']").length');
  return left || !clear ? `Clear history left ${left} tools` : null;
});

const QUERIES = [
  ['compress pdf', 'pdf-compress'], ['compress video', 'video-compress'], ['mute video', 'video-compress'], ['video to mp3', 'video-extract-audio'], ['mov to mp3', 'video-extract-audio'], ['jpg to png', 'image-convert'], ['merge', 'pdf-merge'], ['mp3', 'audio-convert'], ['qr', 'qr-code'],
  ['json', 'json-format'], ['resize image', 'image-resize'], ['pdf to word', 'pdf-to-word'], ['split pdf', 'pdf-split'], ['remove background', 'image-bg-remove'],
  ['password', 'password-gen'], ['word count', 'word-count'], ['unzip', 'zip-extract'], ['base64', 'base64'], ['heic', 'apple-heic'],
  ['gif', 'video-to-gif'], ['ocr', 'apple-ocr-pdf'], ['mp4 to gif', 'video-to-gif'], ['png to svg', 'img-to-svg'], ['pdf to jpg', 'convert-any'], ['crop video', 'video-editor'], ['scan qr code', 'qr-code'], ['csv to json', 'csv-to-json'], ['uuid', 'uuid-gen'], ['trim video', 'video-trim'],
  ['rotate pdf', 'pdf-rotate'], ['color picker', 'color-picker'], ['regex', 'regex-tester'], ['watermark', 'pdf-watermark'],
  // One broad word: the curated best answers in shell/formats.js (BEST).
  ['pdf', 'pdf-merge'], ['image', 'image-editor'], ['heic to jpg', 'apple-heic'], ['mp4', 'video-convert'], ['sign', 'pdf-editor'], ['zip', 'zip-extract'],
];
flow(`command palette: ${QUERIES.length} common queries, expected tool in the top 3`, async (p) => {
  await openApp(p);
  const bad = [];
  for (const [q, id] of QUERIES) {
    await p.ev('window.OXI_PALETTE && window.OXI_PALETTE.close()');
    await p.key('k', { meta: true, code: 75 });
    await p.waitFor('!!document.querySelector(".sx-pal[open]")', 3000);
    await p.ev('(() => { const i = document.querySelector(".sx-pal input"); i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true })); })()');
    await p.type(q);
    await sleep(220);
    const top = await p.ev('[...document.querySelectorAll("#sx-pal-list [role=option]")].slice(0, 3).map((o) => (o.querySelector("a")?.getAttribute("href") || o.dataset.id || "") + "|" + o.textContent.trim().slice(0, 40))');
    const name = ALL_TOOLS.find((t) => t.id === id).name;
    if (!top.some((x) => x.includes(`#/t/${id}|`) || x.split('|')[1].startsWith(name))) bad.push(`"${q}" → ${top.map((x) => x.split('|')[1]).join(' / ')} (wanted ${name})`);
  }
  await p.key('Escape', { code: 27 });
  return bad.length ? bad.join('; ') : null;
});

/** Keyboard only: Tab from the top of the tool page until the primary action or input is reached. */
flow('keyboard-only use of 5 tools (Tab order, visible focus, ⌘↵ runs)', async (p) => {
  const bad = [];
  const cases = [
    { id: 'json-format', text: '{"b":1,"a":[1,2]}', done: '!!document.querySelector("#sx-tool textarea[readonly], #sx-tool .sx-wb__out textarea") && [...document.querySelectorAll("#sx-tool textarea")].some((t) => /\\n\\s+"b"/.test(t.value))' },
    { id: 'password-gen', done: '[...document.querySelectorAll("#sx-tool input, #sx-tool output, #sx-tool code, #sx-tool .tx-out, #sx-tool textarea")].some((e) => ((e.value || e.textContent) || "").length >= 8)' },
    { id: 'image-compress', sample: true, done: 'document.querySelectorAll("#sx-tool .sx-res__item").length > 0' },
    { id: 'pdf-merge', sample: true, done: 'document.querySelectorAll("#sx-tool .sx-res__item").length > 0' },
    { id: 'qr-code', text: 'https://example.com', done: '!!document.querySelector("#sx-tool .sx-wb__out canvas, #sx-tool .sx-wb__out svg, #sx-tool .sx-wb__out img, #sx-tool .sx-res__item")' },
  ];
  for (const c of cases) {
    const t = ALL_TOOLS.find((x) => x.id === c.id);
    await openApp(p, `#/t/${c.id}`);
    await showTool(p, t, false);
    await p.ev('document.activeElement && document.activeElement.blur(); window.scrollTo({ top: 0, behavior: "instant" })');
    const seen = [];
    let reached = null;
    let noRing = [];
    for (let i = 0; i < 60; i++) {
      await p.tab();
      const f = await p.ev(`(() => { const e = document.activeElement; if (!e || e === document.body) return null; const cs = getComputedStyle(e); const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 1) || /\\d+px/.test(cs.boxShadow) && cs.boxShadow !== 'none'; const inTool = !!e.closest('#sx-tool'); return { tag: e.tagName.toLowerCase(), cls: String(e.className || ''), txt: (e.getAttribute('aria-label') || e.textContent || e.placeholder || '').trim().slice(0, 30), ring, inTool, file: e.classList.contains('sx-file__sample') || e.classList.contains('sx-file'), ta: e.tagName === 'TEXTAREA' && !e.readOnly, input: e.tagName === 'INPUT' && e.type === 'text' }; })()`);
      if (!f) continue;
      seen.push(f.txt || f.tag);
      if (f.inTool && !f.ring && f.tag !== 'textarea' && f.tag !== 'input' && f.tag !== 'select') noRing.push(f.txt || f.tag);
      if (c.sample && f.cls.includes('sx-file__sample')) { reached = 'sample'; break; }
      if (c.text && (f.ta || f.input) && f.inTool) { reached = 'text'; break; }
      if (!c.text && !c.sample && f.inTool && f.tag === 'button' && /Generate|New|Regenerate/i.test(f.txt)) { reached = 'btn'; break; }
    }
    if (!reached && (c.text || c.sample)) { bad.push(`${c.id}: Tab never reached the ${c.sample ? 'sample button' : 'text input'} (${seen.slice(-8).join(' › ')})`); continue; }
    if (c.sample) { await p.key('Enter', { code: 13, text: '\r' }); await p.waitFor('!!document.querySelector("#sx-tool .sx-files li, #sx-tool .sx-file.is-loaded")', 15000, 100); await sleep(400); }
    if (c.text) { await p.ev('(() => { const e = document.activeElement; e.value = ""; e.dispatchEvent(new Event("input", { bubbles: true })); })()'); await p.type(c.text); await sleep(500); }
    await p.key('Enter', { meta: true, code: 13 });
    const ok = await p.waitFor(c.done, 30000, 250);
    if (!ok) bad.push(`${c.id}: ⌘↵ / live output produced nothing`);
    if (noRing.length) bad.push(`${c.id}: no visible focus ring on ${[...new Set(noRing)].slice(0, 4).join(', ')}`);
  }
  return bad.join('; ') || null;
});

flow('unknown route and unknown tool id show a helpful page', async (p) => {
  const bad = [];
  await openApp(p, '#/t/no-such-tool');
  await sleep(600);
  const tState = await p.ev('({ hash: location.hash, list: !document.querySelector("#sx-list").hidden, title: document.querySelector("#sx-list-title")?.textContent || "", text: document.querySelector("#sx-list")?.textContent.slice(0, 400) || "", toast: [...document.querySelectorAll(".sx-toast")].map((t) => t.textContent).join(" ") })');
  if (!tState.list || !/no-such-tool|not find|does not exist|No tool/i.test(tState.text + tState.toast)) bad.push(`unknown tool: ${JSON.stringify(tState).slice(0, 200)}`);
  await openApp(p, '#/zzz/qqq');
  await sleep(600);
  const rState = await p.ev('({ hash: location.hash, home: !document.querySelector("#sx-home").hidden, list: !document.querySelector("#sx-list").hidden, text: (document.querySelector("#sx-list:not([hidden])")?.textContent || "") + [...document.querySelectorAll(".sx-toast")].map((t) => t.textContent).join(" ") })');
  if (!/not find|doesn.t exist|does not exist|No page|not found/i.test(rState.text)) bad.push(`unknown route gives no explanation: ${JSON.stringify(rState).slice(0, 200)}`);
  return bad.join('; ') || null;
});

flow('reload on a tool route restores it', async (p) => {
  const bad = [];
  for (const id of ['image-resize', 'json-format', 'pdf-editor', 'convert-any']) {
    const t = ALL_TOOLS.find((x) => x.id === id);
    await openApp(p, '#/');
    await p.ev(`location.hash = "#/t/${id}"`);
    await showTool(p, t, false);
    await p.reload(400);
    await p.waitFor('document.documentElement.classList.contains("sx-ready")', 10000);
    await showTool(p, t, false);
    const ok = await p.ev(isEditor(t) ? '!!document.querySelector("#sx-tool:not([hidden]) .sx-editor-mount button")' : `document.querySelector("#sx-tool:not([hidden]) h1")?.textContent.includes(${JSON.stringify(t.name)})`);
    if (!ok) bad.push(`${id} not restored after reload (hash ${await p.ev('location.hash')})`);
    // Back after a reload still leaves the tool.
    await p.ev('history.back()'); await sleep(500);
    if (await p.ev(`location.hash === "#/t/${id}"`)) bad.push(`${id}: Back after reload stays on the tool`);
  }
  return bad.join('; ') || null;
});

flow('a 50 MB file on a size-limited tool shows a clear message', async (p) => {
  const bad = [];
  // JSON formatter: text tools take files up to 25 MB.
  await openApp(p, '#/t/json-format');
  await showTool(p, ALL_TOOLS.find((x) => x.id === 'json-format'), false);
  await p.ev(`(() => { const f = new File([new Uint8Array(50 * 1024 * 1024).fill(32)], 'huge.json', { type: 'application/json' }); const dt = new DataTransfer(); dt.items.add(f); const t = document.querySelector('#sx-tool .sx-file, #sx-tool textarea') || document.body; for (const type of ['dragenter','dragover','drop']) t.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt })); })()`);
  const msg = await p.waitFor('[...document.querySelectorAll("#sx-tool .sx-status--err, #sx-tool .sx-msg--err, .sx-toast")].map((e) => e.textContent).join(" ").match(/25 MB|too (big|large)|over \\d+ MB/i)?.[0]', 15000, 250);
  if (!msg) bad.push(`json-format: no size message (${await p.ev('[...document.querySelectorAll("#sx-tool .sx-status, .sx-toast")].map((e) => e.textContent).join(" / ").slice(0, 160)')})`);
  // Text to PDF: text files up to 20 MB.
  await openApp(p, '#/t/text-to-pdf');
  await showTool(p, ALL_TOOLS.find((x) => x.id === 'text-to-pdf'), false);
  await p.ev(`(() => { const f = new File([new Uint8Array(50 * 1024 * 1024).fill(97)], 'huge.txt', { type: 'text/plain' }); const dt = new DataTransfer(); dt.items.add(f); const t = document.querySelector('#sx-tool .sx-file') || document.body; for (const type of ['dragenter','dragover','drop']) t.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt })); })()`);
  await sleep(800);
  await p.ev(`(() => { const b = [...document.querySelectorAll('#sx-tool .sx-act--rail')].find((b) => b.getClientRects().length && !b.disabled); if (b) b.click(); })()`);
  const msg2 = await p.waitFor('[...document.querySelectorAll("#sx-tool .sx-status--err, #sx-tool .sx-msg--err, #sx-tool .sx-msg--warn, .sx-toast")].map((e) => e.textContent).join(" ").match(/20 MB|too (big|large)|over \\d+ MB|larger than/i)?.[0]', 20000, 250);
  if (!msg2) bad.push(`text-to-pdf: no size message (${await p.ev('[...document.querySelectorAll("#sx-tool .sx-status, .sx-toast")].map((e) => e.textContent).join(" / ").slice(0, 160)')})`);
  return bad.join('; ') || null;
});

flow('prefers-reduced-motion turns animation off', async (p) => {
  await p.setMedia('light', true);
  await openApp(p, '#/t/pdf-merge');
  const bad = [];
  const check = async (where) => {
    const long = await p.ev(`[...document.querySelectorAll('body *')].filter((e) => e.getClientRects().length).map((e) => { const cs = getComputedStyle(e); const d = (s) => Math.max(...s.split(',').map((x) => parseFloat(x) * (x.trim().endsWith('ms') ? 1 : 1000))); return { e, a: cs.animationName !== 'none' ? d(cs.animationDuration) * (cs.animationIterationCount === 'infinite' ? 1 : 1) : 0, t: d(cs.transitionDuration), inf: cs.animationIterationCount === 'infinite' && cs.animationName !== 'none' }; }).filter((x) => x.a > 10 || x.t > 10).slice(0, 4).map((x) => x.e.tagName.toLowerCase() + '.' + String(x.e.className).split(' ')[0] + ' a=' + x.a + ' t=' + x.t)`);
    if (long.length) bad.push(`${where}: ${long.join(', ')}`);
  };
  await check('tool page');
  await p.ev('location.hash = "#/"'); await sleep(400);
  await check('home');
  await p.ev('history.back()'); await sleep(400);
  const vt = await p.ev('!!document.querySelector("#sx-view.is-enter") && getComputedStyle(document.querySelector("#sx-view")).animationDuration');
  if (vt && parseFloat(vt) > 0.01) bad.push(`enter animation ${vt}`);
  await p.setMedia('light', false);
  return bad.join('; ') || null;
});


/* ------------------------------------------------ search ranking (pure function, no browser)
 * shell/formats.js search() on the real catalog: the top result for each query, and no filler. */
const SEARCH_TOP1 = [
  ['jpg to png','image-convert'],
    ['png to jpg','image-convert'],
    ['webp to jpg','image-convert'],
    ['jpg to webp','image-convert'],
  ['heic to png','apple-heic'],
    ['heic to jpg','apple-heic'],
    ['png to pdf','images-to-pdf'],
    ['jpg to pdf','images-to-pdf'],
    ['photo to pdf','images-to-pdf'],
  ['pdf to word','pdf-to-word'],
    ['pdf to docx','pdf-to-word'],
    ['convert pdf to word online','pdf-to-word'],
    ['docx to pdf','docx-to-pdf'],
    ['word to pdf','docx-to-pdf'],
  ['ppt to pdf','pptx-to-pdf'],
    ['powerpoint to pdf','pptx-to-pdf'],
    ['markdown to pdf','md-to-pdf'],
    ['pdf to text','pdf-extract-text'],
    ['extract images from pdf','pdf-images'],
    ['get pictures out of a pdf','pdf-images'],
  ['excel to csv','xlsx-to-csv'],
    ['csv to excel','convert-any'],
    ['csv to json','csv-to-json'],
    ['json to csv','json-to-csv'],
    ['yaml to json','json-yaml'],
    ['json to yaml','json-yaml'],
  ['mp4 to mp3','video-extract-audio'],
    ['video to mp3','video-extract-audio'],
    ['mov to mp4','video-convert'],
    ['mkv to mp4','video-convert'],
    ['webm to mp4','video-convert'],
    ['mp4 to webm','video-convert'],
  ['gif to mp4','gif-to-video'],
    ['mp4 to gif','video-to-gif'],
    ['wav to mp3','audio-convert'],
    ['flac to mp3','audio-convert'],
    ['m4a to mp3','audio-convert'],
    ['mp3 to wav','audio-convert'],
  ['svg to png','svg-to-png'],
    ['png to svg','img-to-svg'],
    ['pdf to jpg','convert-any'],
    ['pdf to png','convert-any'],
    ['excel to pdf','convert-any'],
    ['html to markdown','html-to-md'],
    ['pdf to svg','pdf-to-svg'],
  ['compress image','image-compress'],
    ['compress jpg','image-compress'],
    ['compress mp4','video-compress'],
    ['compress pdf','pdf-compress'],
    ['reduce pdf size','pdf-compress'],
    ['reduce video size','video-compress'],
    ['reduce file size','pdf-compress'],
  ['rotate pdf','pdf-rotate'],
    ['rotate image','image-rotate'],
    ['rotate video','video-editor'],
    ['crop video','video-editor'],
    ['crop image','image-crop'],
    ['resize image','image-resize'],
    ['resize photo','image-resize'],
  ['merge pdf','pdf-merge'],
    ['merge pdfs','pdf-merge'],
    ['combine pdf files','pdf-merge'],
    ['split pdf','pdf-split'],
    ['sign pdf','pdf-editor'],
    ['unlock pdf','pdf-unlock'],
    ['lock pdf','pdf-protect'],
    ['delete pages','pdf-editor'],
    ['merge','pdf-merge'],
    ['stitch pdfs','pdf-merge'],
    ['remove pdf password','pdf-unlock'],
    ['password protect pdf','pdf-protect'],
  ['remove background','apple-lift'],
    ['remove background from photo','apple-lift'],
    ['blur faces','image-editor'],
    ['trim audio','audio-trim'],
    ['cut mp3','audio-trim'],
    ['trim video','video-trim'],
  ['extract audio from video','video-extract-audio'],
    ['jpeg to pgn','image-convert'],
    ['convertir jpg a png','image-convert'],
    ['JPG TO PNG','image-convert'],
    ['PDF TO WORD','pdf-to-word'],
  ['scan qr code','qr-code'],
    ['qr code','qr-code'],
    ['video to gif','video-to-gif'],
    ['make gif','video-to-gif'],
    ['unzip','zip-extract'],
    ['ocr','apple-ocr-pdf'],
    ['image to text','apple-ocr-doc'],
  ['count words','word-count'],
    ['format json','json-format'],
    ['minify json','json-minify'],
    ['pdf to excel','convert-any'],
    ['remove exif','strip-exif'],
    ['generate password','password-gen'],
    ['pdfs to word','pdf-to-word'],
    ['mp4 → gif','video-to-gif'],
    ['png2jpg','image-convert'],
    ['gifs to mp4','gif-to-video'],
  ['mov to mp3','video-extract-audio'],
    ['qr scanner','qr-code'],
    ['split pdf into pages','pdf-split'],
    ['video to mp4','video-convert'],
    ['tiff to jpg','convert-any'],
    ['avif to png','convert-any'],
    ['image to pdf','images-to-pdf'],
    ['pdf to image','convert-any'],
    ['pdf to html','convert-any'],
    ['compress pdfs','pdf-compress'],
];
/* Related tools only: these must not appear in the results for the query. */
const SEARCH_ABSENT = [
  ['word to pdf', ['pdf-protect', 'pdf-unlock', 'pdf-merge']], ['reduce file size', ['byte-size']], ['pdf to jpg', ['pdf-merge', 'pdf-compress', 'pdf-protect']],
  ['mp4 to gif', ['video-compress', 'image-convert']], ['excel to pdf', ['pdf-compress', 'pdf-editor']], ['scan qr code', ['apple-barcode', 'apple-deskew']],
];
async function searchPhase() {
  const sb = { window: {} };
  sb.window = sb;
  vm.createContext(sb);
  for (const f of ['simple-catalog.js', 'shell/formats.js']) vm.runInContext(fs.readFileSync(path.join(site, f), 'utf8'), sb, { filename: f });
  const S = sb.OXI_FORMATS.search;
  const ids = new Set(sb.OXI_TOOLS.map((t) => t.id));
  for (const [q, id] of SEARCH_TOP1) {
    const r = S(q).map((x) => x.tool.id);
    record('search', `"${q}"`, null, ids.has(id) && r[0] === id, `top ${r.slice(0, 3).join(' / ') || 'nothing'}, wanted ${id}`);
  }
  for (const [q, no] of SEARCH_ABSENT) {
    const r = S(q).map((x) => x.tool.id);
    const hit = no.filter((x) => r.includes(x));
    record('search', `"${q}" has no filler`, null, !hit.length, `unrelated: ${hit.join(', ')}`);
  }
  const cli = sb.OXI_TOOLS.filter((t) => String(t.kind).startsWith('apple:'));
  record('search', 'no command-line-only tool in the web catalog', null, !cli.length, cli.map((t) => t.id).join(', '));
  const lone = SEARCH_TOP1.length;
  record('search', `${lone} queries covered`, null, lone >= 60, `only ${lone}`);
}

async function flowsPhase() {
  for (const f of flowsDef) {
    const p = await browser.page({ width: 1440, height: 900, theme: 'light' });
    const i0 = p.log.length;
    try {
      const err = await f.fn(p);
      const con = consoleSince(p, i0).filter((l) => l.level === 'error');
      record('flow', f.name, null, !err && !con.length, [err, ...con.map((l) => l.text)].filter(Boolean).join(' | '));
    } catch (e) {
      record('flow', f.name, null, false, `crashed: ${e.message}`);
    } finally {
      await p.close();
    }
  }
}

/* ================================================= run */
const t0 = Date.now();
try {
  if (!skip.has('search')) await searchPhase();
  if (!skip.has('layout')) await layoutPhase();
  if (!skip.has('routes')) await routesPhase();
  if (!skip.has('samples')) await samplePhase();
  if (!skip.has('flows')) await flowsPhase();
} finally {
  await cleanup();
}
const phases = [...new Set(results.map((r) => r.phase))];
let fails = 0;
for (const ph of phases) {
  const rs = results.filter((r) => r.phase === ph);
  const bad = rs.filter((r) => !r.ok).length;
  fails += bad;
  console.log(`${bad ? 'FAIL' : 'ok  '} ${ph.padEnd(10)} ${rs.length - bad}/${rs.length}`);
}
if (archOf.size) {
  const n = {};
  for (const a of archOf.values()) n[a] = (n[a] || 0) + 1;
  console.log(`archetypes: ${Object.entries(n).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
}
const total = results.length;
console.log(`qa-sweep: ${total - fails}/${total} checks passed in ${Math.round((Date.now() - t0) / 1000)} s${fs.existsSync(sheetDir) ? `; contact sheets in ${sheetDir}` : ''}`);
if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(results, null, 1));
process.exit(fails ? 1 : 0);
