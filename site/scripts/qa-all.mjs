#!/usr/bin/env node
// Master test runner for the Oxibench web app: one server, every browser suite in sequence, one
// line per suite and a total. Exit code 0 only when every suite passes.
//
//   node site/scripts/qa-all.mjs                         # everything (about 30 to 45 minutes)
//   node site/scripts/qa-all.mjs --only shell-check,qa-sweep
//   node site/scripts/qa-all.mjs --skip test-engine --verbose
//   node site/scripts/qa-all.mjs --list
//   node site/scripts/qa-all.mjs --only convert-matrix --full   # the weekly run: every X → Y → Z chain (about 4,000, ~6 minutes) instead of 320
//
// Ports: the shared server on PORT (default 8133); test-convert.mjs and test-engine.mjs serve
// the site themselves (with and without the _headers file) on 8134 and 8135, convert-matrix on 8136. Each suite runs with
// TMPDIR pointed at a private directory, so the Chrome profiles and fixtures they make are
// removed with it at the end. Full logs: the directory printed at the end (kept only on failure).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (n) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : null; };
const verbose = argv.includes('--verbose');
const PORT = Number(process.env.PORT || 8133);
const BASE = `http://localhost:${PORT}/`;

const dev = (f) => path.join(here, 'dev', f);
// name, script, args, extra env, time limit (minutes)
const SUITES = [
  ['shell-check', dev('shell-check.mjs'), [], {}, 5],
  // Feedback form, anonymous counts, download buttons, privacy page.
  ['connect', dev('connect.mjs'), [], {}, 3],
  // Every tool, category and conversion has its own page: texts, links, sitemap, addresses, 404, no-JS, offline.
  ['seo-check', dev('seo-check.mjs'), [], { BASE: '' }, 10],
  ['shell-ctx', dev('shell-ctx.mjs'), [], {}, 5],
  ['shell-editor', dev('shell-editor.mjs'), [], {}, 5],
  ['tools-text', dev('tools-text.mjs'), [], {}, 25],
  ['tools-pdf', dev('tools-pdf.mjs'), [], {}, 25],
  ['tools-media', dev('tools-media.mjs'), [], {}, 25],
  ['tools-wasm', dev('tools-wasm.mjs'), [], {}, 40],
  // Every option added to the converter and the tool pages: set it, then check what came out.
  ['tool-options', dev('tool-options.mjs'), [], {}, 15],
  ['audio-editor-shell', dev('editors-shell-check.mjs'), ['audio-editor'], {}, 10],
  // Track names over scrolled clips, last frame at the end, sample length (found by the owner).
  ['video-editor-view', dev('video-editor-view.mjs'), [], {}, 4],
  ['video-editor-shell', dev('editors-shell-check.mjs'), ['video-editor'], {}, 10],
  ['image-editor-shell', dev('image-editor-shell.mjs'), [], {}, 10],
  // Selections, layer masks, adjustment layers, retouching, gradient and bucket, distort, background removal, hostile files, phone.
  ['image-editor-pro', dev('image-editor-pro.mjs'), [], {}, 8],
  // Layer effects, text styles and wrapping, own fonts, shapes, crop sizes, guides, export presets, shortcuts.
  ['image-editor-design', dev('image-editor-design.mjs'), [], {}, 8],
  ['image-editor-r2', dev('image-editor-r2.mjs'), [], {}, 5],
  // Templates and photo frames, history thumbnails, export to several sizes, batch edits.
  ['image-editor-r3', dev('image-editor-r3.mjs'), [], {}, 8],
  ['pdf-editor-shell', dev('pdf-editor-shell.mjs'), [], {}, 10],
  // Fillable forms (fill, flatten, hostile forms), find, notes, underline and strike-out, page numbers on export.
  ['pdf-editor-forms', dev('pdf-editor-forms.mjs'), [], {}, 5],
  ['pdf-editor-review', dev('pdf-editor-review.mjs'), [], {}, 5],
  // Editing a PDF's own text in place (fonts, positions, hostile files).
  ['pdf-editor-textedit', dev('pdf-editor-textedit.mjs'), [], {}, 6],
  // Smooth zoom on a short and a long PDF; both ways of opening a PDF give the same editor.
  ['pdf-editor-zoom', dev('pdf-editor-zoom.mjs'), [], {}, 5],
  ['pdf-editor-pictures', dev('pdf-editor-pictures.mjs'), [], {}, 4],
  ['pdf-editor-crop', dev('pdf-editor-crop.mjs'), [], {}, 5],
  ['real-clicks', dev('real-clicks.mjs'), [], {}, 10],
  ['ai-tools', dev('ai-tools.mjs'), ['--offline-models'], { PORT: '8310', BASE: '' }, 12],
  ['editors-early-drop', dev('editors-early-drop.mjs'), [], {}, 5],
  ['sheet-editor-shell', dev('editors-shell-check.mjs'), ['sheet-editor'], {}, 10],
  ['sheet-editor-e2e', dev('sheet-editor-e2e.mjs'), [], {}, 15],
  ['sheet-editor-touch', dev('sheet-editor-touch.mjs'), [], {}, 10],
  ['sheet-editor-hostile', dev('sheet-editor-hostile.mjs'), [], {}, 15],
  ['sheet-editor-perf', dev('sheet-editor-perf.mjs'), [], {}, 15],
  ['sheet-editor-format', dev('sheet-editor-format.mjs'), [], {}, 15],
  // Functions and dynamic arrays, fill series, freeze/hide, multi-sort, conditional formats, validation, notes, charts, filters, print.
  ['sheet-editor-pro', dev('sheet-editor-pro.mjs'), [], {}, 12],
  // Named ranges, 3-D refs, data cleanup, paste special, find across sheets, text import, pivot tables, grouping, ODS conditional formats.
  ['sheet-editor-round2', dev('sheet-editor-round2.mjs'), [], {}, 6],
  ['doc-editor-shell', dev('doc-editor-shell.mjs'), [], {}, 15],
  ['doc-editor-e2e', dev('doc-editor-e2e.mjs'), [], {}, 15],
  ['doc-editor-import', dev('doc-editor-import.mjs'), [], {}, 15],
  ['doc-editor-export', dev('doc-editor-export.mjs'), [], {}, 15],
  ['doc-editor-paste', dev('doc-editor-paste.mjs'), [], {}, 15],
  ['doc-editor-phone', dev('doc-editor-phone.mjs'), [], {}, 15],
  // Colours, fonts, spacing, footnotes, header/footer fields, page setup; table merge/split, widths, cell fills, DOCX round trip.
  ['doc-editor-format', dev('doc-editor-format.mjs'), [], {}, 5],
  ['doc-editor-tables', dev('doc-editor-tables.mjs'), [], {}, 5],
  // List styles, table of contents, regex find and replace, word goal, templates, picture crop.
  ['doc-editor-writing', dev('doc-editor-writing.mjs'), [], {}, 12],
  // X → Y → Z from files the new editors write themselves (their own XLSX/ODS/DOCX), content checked per step.
  ['editor-chains', dev('editor-chains.mjs'), [], {}, 10],
  // The shared editor header and toolbars (editors/frame.js, DESIGN.md §4.1) in all six editors, desktop and phone.
  // Home, lists with filters and arrow keys, pinned tools, synonym search, theme following the system.
  ['shell-ux', dev('shell-ux.mjs'), [], {}, 5],
  ['shell-r3', dev('shell-r3.mjs'), [], {}, 5],
  ['editor-frame', dev('editor-frame.mjs'), [], {}, 20],
  ['used-states', dev('used-states.mjs'), [], {}, 20],
  ['editor-save', dev('editor-save.mjs'), [], {}, 20],
  // The page in the desktop app (site/desktop/) on the app's real bridge, and none of it on the website. Needs target/debug/oxi-desktop.
  ['desktop-page', dev('desktop-page.mjs'), [], {}, 5],
  // The audio and video editors end to end (the scripts make their own ffmpeg fixtures in TMPDIR). Each takes 3 to 40 s.
  ['audio-editor-smoke', dev('audio-editor-smoke.mjs'), [], {}, 3],
  ['audio-editor-e2e', dev('audio-editor-e2e.mjs'), [], {}, 5],
  ['audio-editor-features', dev('audio-editor-features.mjs'), [], {}, 10],
  // Noise reduction, EQ, dynamics, loudness, regions, ringtones, recording and pitch, measured with ffmpeg; the DSP in node.
  ['audio-editor-pro', dev('audio-editor-pro.mjs'), [], {}, 10],
  ['audio-editor-fx', dev('audio-editor-fx.mjs'), [], {}, 2],
  // Volume lines, ducking, crossfades, echo/reverb, karaoke, effect chain, tempo grid, history, ripple delete; a 60-minute file.
  ['audio-editor-r2', dev('audio-editor-r2.mjs'), [], {}, 5],
  ['audio-editor-long', dev('audio-editor-long.mjs'), [], {}, 5],
  ['audio-editor-r3', dev('audio-editor-r3.mjs'), [], {}, 8],
  ['video-editor-e2e', dev('video-editor-e2e.mjs'), [], {}, 5],
  ['video-editor-verify', dev('video-editor-verify.mjs'), [], {}, 5],
  ['video-editor-ui', dev('video-editor-ui.mjs'), [], {}, 10],
  ['video-editor-pro', dev('video-editor-pro.mjs'), [], {}, 8],
  // Project files, shortcuts, export presets and size limits, fades, Ken Burns, loudness, beats, 4K preview copies, keyframes.
  ['video-editor-everyday', dev('video-editor-everyday.mjs'), [], {}, 6],
  // 240-clip timeline speed, curves and LUTs, split screen, chroma key, beat transitions, titles, easing, LUFS meter, saved proxies, export queue, stabilise.
  ['video-editor-studio', dev('video-editor-studio.mjs'), [], {}, 12],
  // Split vocals and instruments, with the real models (skips without OXI_MODEL_DIR/separate).
  ['stems', dev('stems.mjs'), [], { PORT: '8331', BASE: '' }, 6],
  ['video-captions', dev('video-editor-autocaptions.mjs'), [], { PORT: '8330', BASE: '' }, 3],
  ['test-convert', path.join(here, 'test-convert.mjs'), [], { PORT: '8134', BASE: '' }, 60],
  // Every offered pair with its content and metadata checked, 320 sampled X → Y → Z chains, damaged and mislabelled
  // inputs, and a few conversions clicked through the screen (dev/convert-matrix.mjs; about 2 minutes).
  // --full (the weekly run) takes every chain (about 4,000; 6 minutes).
  ['convert-matrix', dev('convert-matrix.mjs'), argv.includes('--full') ? ['--chains', 'all'] : [], { PORT: '8136', BASE: '' }, argv.includes('--full') ? 30 : 10],
  ['test-engine', path.join(here, 'test-engine.mjs'), [], { PORT: '8135', BASE: '' }, 60],
  // XLS, DOC, PSD, TGA and Netpbm through the engine (DOC/PPT fixtures need LibreOffice, else listed as skipped).
  ['convert-matrix-extra', dev('convert-matrix-extra.mjs'), [], { PORT: '8137', BASE: '' }, 5],
  ['convert-options', dev('convert-options.mjs'), [], { PORT: '8138', BASE: '' }, 6],
  // HEIC decoding against Apple's own decode (macOS: needs sips); serves the site itself.
  ['heic-check', dev('heic-check.mjs'), [], { BASE: '' }, 5],
  ['qa-sweep', path.join(here, 'qa-sweep.mjs'), [], {}, 120],
  // These two stage the site like a deploy and serve it themselves.
  ['offline-check', dev('offline-check.mjs'), [], { BASE: '' }, 30],
  ['perf-check', dev('perf-check.mjs'), ['--runs', '3'], { BASE: '' }, 30],
];

if (argv.includes('--list')) { for (const [n] of SUITES) console.log(n); process.exit(0); }
const only = arg('only') ? new Set(arg('only').split(',')) : null;
const skip = new Set((arg('skip') || '').split(',').filter(Boolean));
const run = SUITES.filter(([n]) => (!only || only.has(n)) && !skip.has(n));
for (const n of only || []) if (!SUITES.some(([s]) => s === n)) { console.log(`unknown suite: ${n} (see --list)`); process.exit(2); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oxi-qa-all-'));
const logs = path.join(tmp, 'logs');
fs.mkdirSync(logs);

async function up(url) { try { const r = await fetch(url, { method: 'HEAD' }); return r.ok; } catch { return false; } }
if (await up(BASE)) { console.log(`port ${PORT} is already in use; set PORT to a free one`); process.exit(2); }
const server = spawn(process.execPath, [path.join(here, 'serve.mjs')], { env: { ...process.env, PORT: String(PORT) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.once('data', r));

const children = new Set();
function stopAll() {
  for (const c of children) { try { process.kill(-c.pid, 'SIGKILL'); } catch { try { c.kill('SIGKILL'); } catch { /* gone */ } } }
  try { server.kill(); } catch { /* gone */ }
}
process.on('SIGINT', () => { stopAll(); process.exit(130); });

const fmtTime = (ms) => { const s = Math.round(ms / 1000); return s >= 60 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${s}s`; };
/** The suite's own tally, if it prints one ("173/173", "PASS 12 FAIL 0", "x passed"). */
function tally(out) {
  const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
  const pass = lines.filter((l) => /^(PASS|ok)\b/.test(l)).length;
  const fail = lines.filter((l) => /^(FAIL|not ok)\b/.test(l)).length;
  const last = [...lines].reverse().find((l) => /\d+\s*\/\s*\d+|passed|failed|checks|cases/i.test(l)) || lines[lines.length - 1] || '';
  return { pass, fail, last: last.slice(0, 120) };
}

const results = [];
const t0 = Date.now();
console.log(`qa-all: ${run.length} suites against ${BASE} (logs in ${logs})`);
for (const [name, script, args, env, minutes] of run) {
  const start = Date.now();
  const logFile = path.join(logs, `${name}.log`);
  const out = fs.createWriteStream(logFile);
  let text = '';
  const suiteTmp = fs.mkdtempSync(path.join(tmp, `${name}-`));
  const childEnv = { ...process.env, BASE, PORT: String(PORT), TMPDIR: suiteTmp, ...env };
  if (childEnv.BASE === '') delete childEnv.BASE;
  const code = await new Promise((resolve) => {
    const c = spawn(process.execPath, [script, ...args], { cwd: path.resolve(here, '../..'), env: childEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    children.add(c);
    const onData = (d) => { const s = String(d); text += s; out.write(s); if (verbose) process.stdout.write(s); };
    c.stdout.on('data', onData);
    c.stderr.on('data', onData);
    const timer = setTimeout(() => { onData(`\nqa-all: ${name} hit its ${minutes} minute limit\n`); try { process.kill(-c.pid, 'SIGKILL'); } catch { c.kill('SIGKILL'); } }, minutes * 60000);
    c.on('exit', (code, sig) => { clearTimeout(timer); children.delete(c); resolve(code ?? (sig ? 1 : 0)); });
  });
  out.end();
  // A suite's leftovers (Chrome it left running, profiles, fixtures) are all under suiteTmp.
  await new Promise((r) => { const k = spawn('pkill', ['-9', '-f', suiteTmp]); k.on('exit', r); k.on('error', r); });
  try { fs.rmSync(suiteTmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* still busy */ }
  const t = tally(text);
  const ok = code === 0;
  results.push({ name, ok, code, ms: Date.now() - start, ...t });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(19)} ${fmtTime(Date.now() - start).padStart(6)}  ${t.last}${ok ? '' : `  (exit ${code}, ${t.fail} failing line${t.fail === 1 ? '' : 's'})`}`);
  if (!ok && !verbose) {
    const failing = text.split('\n').filter((l) => /^(FAIL|not ok)\b|Error|error:/i.test(l.trim())).slice(0, 12);
    for (const l of failing) console.log(`      ${l.trim().slice(0, 240)}`);
  }
}
stopAll();
const failed = results.filter((r) => !r.ok);
console.log(`\nqa-all: ${results.length - failed.length}/${results.length} suites passed in ${fmtTime(Date.now() - t0)}${failed.length ? ` — failed: ${failed.map((r) => r.name).join(', ')}` : ''}`);
if (failed.length) console.log(`logs: ${logs}`);
else fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
