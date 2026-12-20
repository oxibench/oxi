#!/usr/bin/env node
// The conversion matrix: every target Convert anything offers for every input format it reads, run in headless
// Chrome through OXI_CONVERT.convert (the path a user's click takes), with each output looked inside:
//   - it decodes again (browser decoders first, the engine's probe and extract tools otherwise);
//   - its content survived: text and table cells, picture shape and quadrant colours (EXIF orientation applied),
//     tone frequency and duration, archive entries and their content, font family and glyphs, page counts;
//   - the metadata survived where the target holds it: document title/author, audio title/artist, video title;
//   - its size is sane (not empty, not over 3 MB for these small inputs);
//   - it ran in a family module, not the 15.9 MB `all` one (except the pairs listed in ALL_OK).
// Then two-step chains X → Y → Z (a seeded sample covering every format as a middle step, or all of them with
// --chains all) with the content checked at the end, and for every input format a truncated file, a mislabelled
// file and an empty file, which must be refused in a plain sentence with a stable code within 60 s, or converted
// into a valid file. Fixtures: convert-matrix-fixtures.mjs. In-page checks: convert-matrix-page.js.
//
//   node site/scripts/dev/convert-matrix.mjs                     # all pairs, 320 sampled chains, hostile inputs
//   node site/scripts/dev/convert-matrix.mjs --chains all        # every chain (slow: thousands)
//   node site/scripts/dev/convert-matrix.mjs --chains 0 --only docx,png --no-hostile
//   node site/scripts/dev/convert-matrix.mjs --json out.json --seed 7
// Serves the site itself on PORT (default 8181) unless BASE is set. Exit 1 on any failure.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './shell-cdp.mjs';
import { makeFixtures, DERIVED } from './convert-matrix-fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const only = arg('--only') ? new Set(arg('--only').split(',')) : null;
const chainArg = arg('--chains') ?? '320';
const seed = Number(arg('--seed') ?? 1);
const jsonOut = arg('--json');
const noHostile = argv.includes('--no-hostile');
const noUi = argv.includes('--no-ui');
// One per kind, through the real screen: clicks, the Convert button, the Download button.
const UI_CASES = [['report.docx', 'pdf'], ['photo.jpg', 'webp'], ['deck.pptx', 'svg'], ['report.pdf', 'png'], ['clip.mkv', 'mp3'], ['book.xlsx', 'csv'], ['pack.zip', '7z'], ['tone.flac', 'opus'], ['font.ttf', 'woff2'], ['data.yaml', 'xlsx']];
const verbose = argv.includes('--verbose');
const PORT = Number(process.env.PORT || 8181);
const t0 = Date.now();

// Not `oxi-*`: other suites sweep those temp folders. The fixtures are read into memory at once, so a sweep
// during a long run cannot take them away.
const fx = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-cm-fx-'));
process.once('exit', () => { try { fs.rmSync(fx, { recursive: true, force: true }); } catch { /* busy */ } });
const { skipped } = makeFixtures(fx);
const FX = new Map(fs.readdirSync(fx).filter((f) => fs.statSync(path.join(fx, f)).isFile()).map((f) => [f, fs.readFileSync(path.join(fx, f))]));
fs.rmSync(fx, { recursive: true, force: true });

let server = null;
let base = process.env.BASE;
if (!base) {
  server = spawn(process.execPath, [path.join(here, '..', 'serve.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((r) => server.stdout.once('data', r));
  base = `http://localhost:${PORT}/`;
}
const browser = await launch();
const stop = () => { browser.close(); try { if (server) server.kill(); } catch { /* gone */ } };
process.once('SIGINT', () => { stop(); process.exit(130); });

const R = { pairs: [], chains: [], hostile: [], derived: [], ui: [], targets: {}, skipped };
// Known gaps: losses no fix outside oxi-core can avoid today, with the reason. A result whose every
// problem matches one is reported as a gap (not a pass, not a failure) and listed in the summary.
const GAPS = [
  { from: ['xlsx', 'ods'], re: /^(title|author) “/, why: "a spreadsheet's title and author: the Table IR in oxi-core has no metadata field, so no sheet route can carry them" },
];
function triage(r, from) {
  if (r.ok || !r.problems || !r.problems.length) return r;
  const g = GAPS.find((x) => x.from.includes(from) && r.problems.every((p) => x.re.test(p.replace(/^[^:]+\.\w+: /, ''))));
  return g ? { ...r, ok: true, gap: g.why } : r;
}
// Offered pairs that may download the `all` module (15.9 MB): each needs two families no smaller module holds
// together (Typst output from PDF; AVIF with the SVG tracer or renderer). Any other pair in `all` is a failure.
const ALL_OK = new Set(['pdf>typst', 'avif>svg', 'svg>avif']);
// Pairs that reach `all` only because of the tool step site/convert.js adds: slides to images use `pdf.render`
// (the slides module has `render.rasterize` and no PDF renderer), documents and sheets to SVG use `render.to-svg`
// (the office-pdf module has `pdf.to-svg`, no vector pages). Reported as gaps until convert.js picks those tools.
const SLIDES = new Set(['pptx', 'odp']);
const SITE_STEP = (from, to) => (SLIDES.has(from) && ['png', 'jpeg', 'webp'].includes(to)) || (!SLIDES.has(from) && from !== 'pdf' && to === 'svg' && !['png', 'jpeg', 'webp', 'gif', 'tiff', 'bmp', 'ico', 'qoi', 'avif', 'heic', 'svg'].includes(from));
function weigh(r, from, to) {
  if (!r.ok || r.module !== 'all' || ALL_OK.has(`${from}>${to}`)) return r;
  const problem = 'ran in the 15.9 MB `all` module; a family module should hold this route';
  if (SITE_STEP(from, to)) return { ...r, ok: true, gap: 'runs in the 15.9 MB `all` module until site/convert.js uses render.rasterize for slides and pdf.to-svg for documents and sheets', problems: [problem] };
  return { ...r, ok: false, problems: [...(r.problems || []), problem] };
}
const J = JSON.stringify;
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;
try {
  const p = await browser.page({ width: 1280, height: 900 });
  await p.go(`${base.replace(/\/$/, '')}/?mode=simple`, 1200);
  for (let i = 0; i < 200 && !(await p.ev('!!window.OXI_CONVERT && !!window.OXI_WASM_BRIDGE').catch(() => false)); i++) await p.sleep(100);
  await p.ev(fs.readFileSync(path.join(here, 'convert-matrix-page.js'), 'utf8'));
  for (const [f, data] of FX) await p.ev(`__cm.put(${J(f)}, ${J(data.toString('base64'))})`);

  // Formats nothing local writes are made by the engine, through the same converter.
  for (const [name, from, fmt] of DERIVED) {
    const r = await p.ev(`(async () => { try { const x = await OXI_CONVERT.convert(__cm.files.get(${J(from)}), ${J(fmt)}, {}); __cm.files.set(${J(name)}, new File([x.files[0].blob], ${J(name)})); return { ok: true }; } catch (e) { return { ok: false, code: e.code, message: e.message }; } })()`);
    R.derived.push({ name, ...r });
    if (!r.ok) console.log(`FAIL fixture ${name}: ${r.code} ${r.message}`);
  }

  /* ---------------- pairs */
  const names = (await p.ev('[...__cm.files.keys()]')).sort().filter((n) => !only || only.has(n) || only.has(n.split('.').pop()));
  console.log(`\nPairs (${names.length} inputs)`);
  const sources = [];
  for (const name of names) {
    const t = await p.ev(`__cm.targets(${J(name)})`);
    R.targets[name] = t;
    sources.push({ name, from: t.from, list: t.list });
    if (!t.list.length) { console.log(`  --   ${name} (${t.from}): no targets offered`); continue; }
    const sf = await p.ev(`__cm.sourceFacts(${J(name)}).then((s) => ({ exp: s.exp, errors: s.facts.errors }))`);
    if (sf.errors.length) console.log(`  note ${name}: source not fully readable: ${sf.errors.join('; ')}`);
    for (const to of t.list) {
      const r = weigh(triage(await p.ev(`__cm.pair(${J(name)}, ${J(to)})`), t.from), t.from, to);
      R.pairs.push({ source: name, from: t.from, to, ...r });
      const why = r.ok ? '' : r.code ? `${r.code}: ${r.message}` : r.problems.join('; ');
      if (r.gap) console.log(`gap  ${t.from} → ${to}  [${name}]  ${r.problems.join('; ')}`);
      else if (!r.ok || verbose) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${t.from} → ${to}  [${name}, ${r.module || '-'}, ${r.ms} ms]  ${why}`);
    }
    const mine = R.pairs.filter((x) => x.source === name);
    console.log(`  ${name.padEnd(15)} ${t.from.padEnd(9)} ${mine.filter((x) => x.ok).length}/${mine.length}`);
  }

  /* ---------------- chains */
  const nChains = chainArg === 'all' ? Infinity : Number(chainArg);
  if (nChains > 0) {
    const cands = [];
    for (const r of R.pairs.filter((x) => x.ok)) {
      const m = await p.ev(`__cm.middle(${J(r.source)}, ${J(r.to)})`);
      if (!m) continue;
      for (const z of m.list) cands.push({ source: r.source, x: r.from, y: r.to, ymid: m.from, z });
    }
    // Seeded shuffle, then coverage first: every middle format (twice, distinct finals), every final, every start.
    let s = seed >>> 0;
    const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    for (let i = cands.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [cands[i], cands[j]] = [cands[j], cands[i]]; }
    let pick;
    if (nChains >= cands.length) pick = cands;
    else {
      const chosen = new Set();
      const take = (c) => { if (chosen.size < nChains) chosen.add(c); };
      for (const y of [...new Set(cands.map((c) => c.y))]) {
        const zs = new Set();
        for (const c of cands) if (c.y === y && !zs.has(c.z) && zs.size < 2) { zs.add(c.z); take(c); }
      }
      for (const z of [...new Set(cands.map((c) => c.z))]) if (![...chosen].some((c) => c.z === z)) take(cands.find((c) => c.z === z));
      for (const x of [...new Set(cands.map((c) => c.source))]) if (![...chosen].some((c) => c.source === x)) take(cands.find((c) => c.source === x));
      for (const c of cands) { if (chosen.size >= nChains) break; take(c); }
      pick = [...chosen];
    }
    console.log(`\nChains: ${pick.length} of ${cands.length} possible X → Y → Z (seed ${seed})`);
    for (const c of pick) {
      const r = triage(await p.ev(`__cm.chain(${J(c.source)}, ${J(c.y)}, ${J(c.z)})`), c.x);
      R.chains.push({ ...c, ...r });
      const why = r.ok ? '' : r.code ? `${r.code}: ${r.message}` : r.problems.join('; ');
      if (r.gap) console.log(`gap  ${c.x} → ${c.y} → ${c.z}  [${c.source}]  ${r.problems.join('; ')}`);
      else if (!r.ok || verbose) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${c.x} → ${c.y} → ${c.z}  [${c.source}, ${r.ms} ms]  ${why}`);
    }
    R.chainCandidates = cands.length;
  }

  /* ---------------- hostile input */
  if (!noHostile) {
    console.log('\nInvalid input');
    const seen = new Set();
    for (const src of sources) {
      if (seen.has(src.from) || !src.from) continue;
      seen.add(src.from);
      const name = src.name;
      const textual = await p.ev(`(async () => { const b = new Uint8Array(await __cm.files.get(${J(name)}).slice(0, 512).arrayBuffer()); return b.every((x) => x === 9 || x === 10 || x === 13 || (x >= 32 && x < 127)); })()`);
      const cases = [
        ['truncated', `(async () => { const f = __cm.files.get(${J(name)}); return new File([f.slice(0, Math.max(1, Math.floor(f.size * 0.45)))], ${J(name)}); })()`],
        ['mislabelled', `(async () => new File([__cm.files.get(${J(textual ? 'photo.png' : 'notes.txt')})], ${J(name)}))()`],
        ['empty', `(async () => new File([], ${J(name)}))()`],
      ];
      for (const [label, make] of cases) {
        const r = await p.ev(`(async () => { const f = await ${make}; return __cm.hostile(${J(`${label} ${name}`)}, f, ${J(src.list[0] || null)}); })()`);
        R.hostile.push({ from: src.from, ...r });
        const detail = r.outcome === 'refused' ? `${r.code}: ${r.message}` : r.outcome;
        if (!r.ok || verbose) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${label.padEnd(11)} ${name.padEnd(15)} → ${r.to || '-'}  ${detail}${r.problems && r.problems.length ? `  (${r.problems.join('; ')})` : ''}`);
      }
    }
  }
  /* ---------------- the screen: a few conversions clicked through the tool, the download checked */
  if (!noUi) {
    console.log('\nThrough the tool screen');
    for (const [name, to] of UI_CASES) {
      if (!R.targets[name] || !R.targets[name].list.includes(to)) continue;
      // A fresh page per case: the tool keeps the files added before, as it should for a person.
      await p.go(`${base.replace(/\/$/, '')}/?mode=simple`, 600);
      for (let i = 0; i < 200 && !(await p.ev('!!window.OXI_CONVERT && !!window.OXI_WASM_BRIDGE').catch(() => false)); i++) await p.sleep(100);
      await p.ev(fs.readFileSync(path.join(here, 'convert-matrix-page.js'), 'utf8'));
      for (const f of new Set([name, 'photo.png'])) await p.ev(`__cm.put(${J(f)}, ${J(FX.get(f).toString('base64'))})`);
      const r = await p.ev(`__cm.ui(${J(name)}, ${J(to)})`);
      R.ui.push({ source: name, to, ...r });
      const why = r.ok ? `${r.name}, ${r.size} B` : r.code ? `${r.code}: ${r.message}` : r.problems.join('; ');
      console.log(`${r.ok ? 'ok  ' : 'FAIL'} ui ${name} → ${to}  [${r.ms} ms]  ${why}`);
    }
  }

  R.pageErrors = p.errors.slice(0, 20);
} finally {
  stop();
}

/* ---------------- summary */
const tally = (list) => `${list.filter((x) => x.ok).length}/${list.length}`;
const fmts = [...new Set(R.pairs.map((x) => x.from).concat(R.hostile.map((x) => x.from)))].sort();
console.log('\nSummary by input format');
console.log(`  ${'format'.padEnd(10)} ${'pairs'.padStart(7)} ${'chains from'.padStart(12)} ${'as middle'.padStart(10)} ${'invalid'.padStart(8)}`);
for (const f of fmts) {
  const row = [R.pairs.filter((x) => x.from === f), R.chains.filter((x) => x.x === f), R.chains.filter((x) => x.y === f), R.hostile.filter((x) => x.from === f)];
  console.log(`  ${f.padEnd(10)} ${tally(row[0]).padStart(7)} ${tally(row[1]).padStart(12)} ${tally(row[2]).padStart(10)} ${tally(row[3]).padStart(8)}`);
}
const fails = [...R.pairs, ...R.chains, ...R.hostile, ...R.derived, ...R.ui].filter((x) => !x.ok);
const gaps = [...R.pairs, ...R.chains].filter((x) => x.gap);
if (gaps.length) {
  console.log(`\nKnown gaps (${gaps.length} results, counted as passing):`);
  for (const why of new Set(gaps.map((g) => g.gap))) console.log(`  ${gaps.filter((g) => g.gap === why).length} × ${why}`);
}
if (R.skipped.length) console.log(`\nFixtures not made: ${R.skipped.join(' | ')}`);
if (R.pageErrors && R.pageErrors.length) console.log(`\nPage errors:\n  ${R.pageErrors.join('\n  ')}`);
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(R, null, 1));
console.log(`\nconvert-matrix: pairs ${tally(R.pairs)}, chains ${tally(R.chains)}, invalid inputs ${tally(R.hostile)}, screen ${tally(R.ui)}, fixtures ${tally(R.derived)}${gaps.length ? `, ${gaps.length} known gaps` : ''} in ${secs(Date.now() - t0)}`);
process.exit(fails.length || R.skipped.length ? 1 : 0);
